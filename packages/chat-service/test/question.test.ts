// What one question and its answer cost of the host's day, from what the person writes to the last
// change of a message. The engine asks for what a real one does. A change that makes one dearer has
// to say so here.
import { pbkdf2 } from "node:crypto";
import { chatFilePath } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DAY, MINUTE } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import { createServer, DIRECT, soon, type Server } from "./listener/server.ts";
import { engineKey, type EngineKey, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, FACE, type World } from "./world.ts";

const BEA = "800000000000000001";
const CHANNEL = "600000000000000001";
/** Questions through a day, for what is only deleted later. */
const MANY = 20;

/**
 * As measured: requests to the Worker, requests to the rooms, rows read and rows written. First one
 * by itself, then with everything that is deleted later.
 */
type Measured = [alone: number[], everything: number[]];
const COST = {
  slack: {
    plain: [
      [1, 4.15, 41, 10],
      [1, 4.25, 45.4, 13.7],
    ],
    reads: [
      [2, 6.15, 48, 11],
      [2, 7.25, 65.4, 20.5],
    ],
    gives: [
      [2, 8.2, 65, 14],
      [2, 8.3, 71.35, 19.7],
    ],
    posts: [
      [2, 8.3, 86, 20],
      [2, 9.4, 108.7, 32.65],
    ],
  },
  discord: {
    plain: [
      [1, 4.15, 43, 12],
      [1, 5.25, 67.7, 21.7],
    ],
    reads: [
      [2, 6.15, 51, 14],
      [2, 8.25, 89.7, 32.5],
    ],
    gives: [
      [2, 8.15, 56, 16],
      [2, 9.25, 81.7, 26.7],
    ],
    posts: [
      [2, 7.25, 72, 18],
      [2, 8.35, 98.9, 29.65],
    ],
  },
  listener: {
    mention: [
      [2, 17.75, 140, 36],
      [2, 18.85, 206.65, 52.65],
    ],
    direct: [
      [0, 7.35, 48, 14],
      [0, 8.45, 72.75, 22.7],
    ],
  },
} satisfies Record<string, Record<string, Measured>>;
/** Less than one request or one written row for each question. */
const SPARE = [0, 0.5, 5, 0.5];

let world: World;
let own: EngineKey;
let engine: StandInEngine;
let number: number;
let close: () => Promise<void>;
beforeEach(async () => {
  world = await createWorld();
  close = world.close;
  own = engineKey();
  engine = await world.engine({}, own);
  number = 0;
});
afterEach(() => close());

const costs = () => ({
  worker: world.host.asked(),
  rooms: world.host.requests(),
  ...world.host.rows(),
});
type Costs = ReturnType<typeof costs>;
const since = (before: Costs, times = 1): Costs => {
  const now = costs();
  const one = (kind: keyof Costs) => Math.round(((now[kind] - before[kind]) / times) * 100) / 100;
  return { worker: one("worker"), rooms: one("rooms"), read: one("read"), written: one("written") };
};
const later = async (ms: number) => {
  world.pass(ms);
  await world.host.tick();
  await world.host.settled();
};
/** One by itself, and one of many with everything that is deleted after them. */
const measure = async (question: () => Promise<void>) => {
  await later(3 * DAY);
  await question();
  await world.host.settled();
  let before = costs();
  await question();
  await world.host.settled();
  const alone = since(before);
  await later(3 * DAY);
  await later(3 * DAY);
  before = costs();
  for (let i = 0; i < MANY; i += 1) {
    await question();
    await later(30 * MINUTE);
  }
  for (let i = 0; i < 4; i += 1) await later(DAY);
  return [alone, since(before, MANY)].map(({ worker, rooms, read, written }) => [
    worker,
    rooms,
    read,
    written,
  ]);
};
/** Fails for a cheaper one too: then its numbers above come down. */
const expectCost = async (question: () => Promise<void>, known: Measured) => {
  const cost = await measure(question);
  const other = cost.flatMap((one, i) =>
    one.filter((n, kind) => Math.abs(n - known[i]![kind]!) > SPARE[kind]!),
  );
  expect(other, `measured ${JSON.stringify(cost)}`).toEqual([]);
};
/** What the engine sends is about the last question it was handed, as each is told until it ends. */
const asked = () => {
  const delivery = engine.deliveries.findLast((one) => "text" in one);
  return delivery!.eventId;
};
const send = async (threadId: string, what: object, reply?: string) => {
  const answer = await engine.call({
    kind: "send",
    sendId: world.sendId(),
    linkId: "link-1",
    threadId,
    eventId: asked(),
    at: world.now(),
    ...(reply !== undefined && { reply }),
    what,
  });
  expect(answer).toMatchObject({ value: { outcome: "posted" } });
};
/** The last thing the engine was handed, once it has it. */
const handed = async () => {
  await world.host.settled();
  return engine.deliveries.at(-1)!;
};
const DONE = { as: "status", status: "done" };
const ANSWER = { as: "post", text: "the answer" };
const answered = async (threadId: string, reply?: string) => {
  await send(threadId, ANSWER, reply);
  await send(threadId, DONE, reply);
};
const read = async (id: string) => {
  const file = await world.file(own, "GET", chatFilePath("link-1", id));
  expect(file.status).toBe(200);
  await file.arrayBuffer();
};

describe("nobody asking", () => {
  const cost = ([worker, rooms, read, written]: number[]) => ({ worker, rooms, read, written });
  const nothing = cost([0, 0, 0, 0]);

  it("#4187: an engine that waits costs nothing, however long and however often it pings", async () => {
    await world.link(engine);
    await later(3 * DAY);
    await later(3 * DAY);
    const before = costs();
    for (let i = 0; i < 10 * 24; i += 1) {
      const back = new Promise((resolve) => engine.socket.once("pong", resolve));
      engine.socket.ping();
      await back;
      await later(DAY / 24);
    }
    expect(since(before)).toEqual(nothing);
  });

  it("#4187: a connection after a cut costs two requests and writes nothing", async () => {
    await world.link(engine);
    await later(3 * DAY);
    await later(3 * DAY);
    const before = costs();
    engine.socket.terminate();
    await world.engine({}, own);
    await world.host.settled();
    expect(since(before)).toEqual(cost([1, 1.05, 9, 0]));
  });

  it("#4187: what Slack says of the bot's own message costs two requests and writes nothing", async () => {
    await world.link(engine);
    await later(3 * DAY);
    await later(3 * DAY);
    const before = costs();
    await world.post(world.event(world.direct("the answer", { bot_id: "B0APP" })));
    await world.host.settled();
    expect(since(before)).toEqual(cost([1, 1, 1, 0]));
  });
});

describe("one question in Slack", () => {
  const ask = async (more: object = {}) => {
    const message = world.direct("What's next?", more);
    await world.post(world.event(message));
    expect(await handed()).toMatchObject({ threadId: message.ts });
    return message.ts;
  };

  it("#4187: plain", async () => {
    await world.link(engine);
    await expectCost(async () => answered(await ask()), COST.slack.plain);
  });

  it("#4187: with a file, which the bot reads", async () => {
    await world.link(engine);
    const question = async () => {
      const id = `F0IN${(number += 1)}`;
      const files = [{ id, user: ANA, name: "plan.pdf", mimetype: "application/pdf", size: 5 }];
      const thread = await ask({ subtype: "file_share", files });
      await read(id);
      await answered(thread);
    };
    await expectCost(question, COST.slack.reads);
  });

  it("#4187: answered with a file", async () => {
    await world.link(engine);
    const question = async () => {
      const thread = await ask();
      await send(thread, ANSWER);
      const given = { name: "plan.pdf", size: "5" };
      const file = await world.file(own, "POST", chatFilePath("link-1"), given, "hello");
      const { id } = (await file.json()) as { id: string };
      world.pass(3_000);
      await send(thread, { as: "files", files: [id] });
      await send(thread, DONE);
    };
    await expectCost(question, COST.slack.gives);
  });

  it("#4187: in a channel, with Post", async () => {
    const { request } = await world.signIn(engine);
    await world.post(world.event(world.mention("here")));
    await engine.seen("place");
    const link = { kind: "link", linkId: "link-1", request, placeId: "C0GENERAL", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    const question = async () => {
      const mention = world.mention("What's next?");
      await world.post(world.event(mention));
      await handed();
      const card = `card-${(number += 1)}`;
      await send(mention.ts, { as: "card", card, text: "the answer" });
      await send(mention.ts, DONE);
      await world.post(
        world.slackAction({
          type: "block_actions",
          channel: { id: "C0GENERAL" },
          response_url: `https://hooks.slack.com/actions/T0/2/press${number}`,
          actions: [{ action_id: "post", value: `link-1 ${card}`, action_ts: world.stamp() }],
        }),
      );
      expect(await handed()).toMatchObject({ kind: "press", card });
      await send(mention.ts, ANSWER);
      await send(mention.ts, { as: "card-gone", card, posted: true });
    };
    await expectCost(question, COST.slack.posts);
  });
  it("line held", async () => {
    const release = world.slack.hold("chat.postEphemeral");
    const { request } = await world.signIn(engine);
    await world.post(world.event(world.mention("here")));
    await engine.seen("place");
    const link = { kind: "link", linkId: "link-1", request, placeId: "C0GENERAL", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    const question = async () => {
      const mention = world.mention("What's next?");
      await world.post(world.event(mention));
      await handed();
      const card = `card-${(number += 1)}`;
      await send(mention.ts, { as: "card", card, text: "the answer" });
      await send(mention.ts, DONE);
      await world.post(
        world.slackAction({
          type: "block_actions",
          channel: { id: "C0GENERAL" },
          response_url: `https://hooks.slack.com/actions/T0/2/press${number}`,
          actions: [{ action_id: "post", value: `link-1 ${card}`, action_ts: world.stamp() }],
        }),
      );
      expect(await handed()).toMatchObject({ kind: "press", card });
      await send(mention.ts, ANSWER);
      await send(mention.ts, { as: "card-gone", card, posted: true });
    };
    setTimeout(release, 100);
    await expectCost(question, COST.slack.posts);
  });
  it.each(Array.from({ length: 300 }, (_, at) => at))("busy %i", async () => {
    let on = true;
    const keep = () => {
      if (on) pbkdf2("a", "b", 20_000, 32, "sha256", keep);
    };
    for (let i = 0; i < 12; i += 1) keep();
    try {
    const { request } = await world.signIn(engine);
    await world.post(world.event(world.mention("here")));
    await engine.seen("place");
    const link = { kind: "link", linkId: "link-1", request, placeId: "C0GENERAL", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    const question = async () => {
      const mention = world.mention("What's next?");
      await world.post(world.event(mention));
      await handed();
      const card = `card-${(number += 1)}`;
      await send(mention.ts, { as: "card", card, text: "the answer" });
      await send(mention.ts, DONE);
      await world.post(
        world.slackAction({
          type: "block_actions",
          channel: { id: "C0GENERAL" },
          response_url: `https://hooks.slack.com/actions/T0/2/press${number}`,
          actions: [{ action_id: "post", value: `link-1 ${card}`, action_ts: world.stamp() }],
        }),
      );
      expect(await handed()).toMatchObject({ kind: "press", card });
      await send(mention.ts, ANSWER);
      await send(mention.ts, { as: "card-gone", card, posted: true });
    };
    await later(3 * DAY);
    on = false;
    await question();
    } finally {
      on = false;
    }
  });
});

describe("one command at Discord", () => {
  const ask = async (file?: string) => {
    const option = { type: 3, name: "question", value: "What's next?" };
    const attachment = {
      id: file,
      filename: "plan.pdf",
      size: 5,
      url: "https://cdn.discordapp.com/attachments/1/2/plan.pdf",
    };
    const data = {
      type: 1,
      name: "ask",
      options: [option, ...(file ? [{ type: 11, name: "file", value: file }] : [])],
      ...(file && { resolved: { attachments: { [file]: attachment } } }),
    };
    expect(await world.discordCommand(BEA, data)).toMatchObject({ type: 5 });
    const { threadId, reply } = await handed();
    return { threadId, reply: reply!.token };
  };

  it("#4187: plain", async () => {
    await world.linkDiscord(engine, BEA);
    const question = async () => {
      const { threadId, reply } = await ask();
      await answered(threadId, reply);
    };
    await expectCost(question, COST.discord.plain);
  });

  it("#4187: with a file, which the bot reads", async () => {
    await world.linkDiscord(engine, BEA);
    const question = async () => {
      const id = `4${String((number += 1)).padStart(17, "0")}`;
      const { threadId, reply } = await ask(id);
      await read(id);
      await answered(threadId, reply);
    };
    await expectCost(question, COST.discord.reads);
  });

  it("#4187: answered with a file", async () => {
    await world.linkDiscord(engine, BEA);
    const question = async () => {
      const { threadId, reply } = await ask();
      await send(threadId, ANSWER, reply);
      const named = { sendId: world.sendId(), at: world.now(), threadId, eventId: asked(), reply };
      const given = { name: "plan.pdf", size: "5", send: JSON.stringify(named) };
      const file = await world.file(own, "POST", chatFilePath("link-1"), given, "hello");
      expect(await file.json()).toEqual({ outcome: "posted" });
      await send(threadId, DONE, reply);
    };
    await expectCost(question, COST.discord.gives);
  });

  it("#4187: in a server, with Post", async () => {
    await world.linkDiscord(engine, BEA, CHANNEL);
    const question = async () => {
      const { threadId, reply } = await ask();
      const card = `card-${(number += 1)}`;
      await send(threadId, { as: "card", card, text: "the answer" }, reply);
      const press = { component_type: 2, custom_id: `post ${card}` };
      expect(await world.discordCommand(BEA, press, { type: 3 })).toMatchObject({ type: 6 });
      expect(await handed()).toMatchObject({ kind: "press", card });
      await send(threadId, ANSWER, reply);
      await send(threadId, { as: "card-gone", card, posted: true }, reply);
    };
    await expectCost(question, COST.discord.posts);
  });
});

describe("one message to the app's bot at Discord", () => {
  let server: Server;
  beforeEach(async () => {
    await close();
    server = await createServer();
    ({ world, close } = server);
    engine = await world.engine({}, own);
  });
  /** What the engine was handed for it, once the app shows that it works. */
  const heard = async (message: ReturnType<Server["direct"]>, thread: string, line: string) => {
    server.gateway.happen("MESSAGE_CREATE", message);
    await engine.seen("event", ({ eventId }) => eventId === message.id);
    await soon(() => expect(server.gateway.texts(thread).at(-1)).toBe(line));
  };

  it("#4187: a mention, looked at and posted", async () => {
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const question = async () => {
      const message = server.message();
      const thread = message.id;
      await heard(message, thread, LINES.serverWorking());
      const card = `card-${(number += 1)}`;
      const answer = { as: "card", card, text: "the answer" };
      await send(thread, answer);
      await send(thread, DONE);
      const press = async (name: string) => {
        await server.press(`${name} ${card}`, thread);
        const pressed = await handed();
        expect(pressed).toMatchObject({ kind: "press", press: name, card });
        return pressed.reply!.token;
      };
      const reply = await press("see");
      await send(thread, answer, reply);
      await press("post");
      const gone = { as: "card-gone", card, posted: true };
      await send(thread, gone);
      await send(thread, gone, reply);
      await send(thread, ANSWER);
      expect(server.gateway.texts(thread)).toEqual([ANSWER.text]);
    };
    await expectCost(question, COST.listener.mention);
    expect(server.gateway.texts(CHANNEL)).toEqual([]);
  });

  it("#4187: a direct message", async () => {
    await server.link(engine, "direct");
    await server.ready(server.listen());
    const question = async () => {
      await heard(server.direct("What's next?"), DIRECT, LINES.working(FACE.name));
      await answered(DIRECT);
      expect(server.gateway.texts(DIRECT).at(-1)).toBe(ANSWER.text);
    };
    await expectCost(question, COST.listener.direct);
  });
});
