// A message at Discord, from what a person types to what they see: `chat-both-ends.ts`.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { soon, underQuestion } from "../../engine/test/chat-service-stand-in.ts";
import { EngineRoom } from "../src/engine-room.ts";
import { LINES } from "../src/words.ts";
import { ANSWER, COMMAND, MINUTE, POSTED, talks, WRITTEN } from "./chat-both-ends.ts";
import { atDiscord, bothEnds, type Ends } from "./chat-ends.ts";
import { APP } from "./world.ts";

talks(WRITTEN);

it.each(["command", "written"] as const)(
  "#6459: after reconnect every private Discord copy gets its result once (%s)",
  async (way) => {
    const ends = await bothEnds();
    const person = atDiscord(ends, way);
    const { discord } = ends.world;
    const { gateway } = ends.server;
    await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("Is the light on?", "channel");
    const copies = way === "written" ? 2 : 1;
    const card = COMMAND.card(ANSWER)[0]!;
    if (way === "written") {
      await soon(() => expect(person.sees("channel")).toContain(WRITTEN.ready![0]));
      await person.presses("See it", "channel");
      await soon(() => expect(person.sees("channel")).toContain(card));
      await person.presses("See it", "channel");
    }
    await soon(() =>
      expect(person.sees("channel").filter((line) => line === card)).toHaveLength(copies),
    );
    await ends.quiet();
    const held = Promise.withResolvers<void>();
    if (way === "written") gateway.next.push(held.promise);
    const release = way === "written" ? held.resolve : discord.hold(`POST /webhooks/${APP}/T`);
    onTestFinished(() => release());
    // A command shows nobody else what it asked.
    const posted = underQuestion(ANSWER, way === "written" ? "" : "Is the light on?");
    const posts = () =>
      (way === "written" ? gateway.asked : discord.calls).filter(
        ({ call, body }) => call.startsWith("POST ") && body.content === posted,
      ).length;
    await person.presses("Post", "channel");
    await soon(() => expect(posts()).toBe(1));
    ends.sticks("out");
    release();
    await soon(() => expect(ends.engine.links()?.waiting).toEqual([]));
    expect(person.sees("channel")).toContain(card);
    await ends.blinks();
    const after = [...before, ANSWER, ...Array<string>(copies).fill(POSTED)].toSorted();
    await soon(() => expect(person.sees("channel").toSorted()).toEqual(after));
    await ends.blinks();
    await ends.quiet();
    expect(person.sees("channel").toSorted()).toEqual(after);
    expect(posts()).toBe(1);
  },
);

it("#5896: a Discord mention deleted while its thread opens starts no run", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  const { gateway } = ends.server;
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const thread = Promise.withResolvers<void>();
  const deleted = vi.spyOn(EngineRoom.prototype, "takeBack");
  try {
    gateway.next.push(thread.promise);
    await person.types("Is the light on?", "channel");
    await soon(() => expect(gateway.next).toEqual([]));
    await person.deletes!();
    await soon(() => expect(deleted).toHaveBeenCalledOnce());
    await deleted.mock.results[0]!.value;
  } finally {
    deleted.mockRestore();
    thread.resolve();
  }
  await ends.quiet();
  expect(ends.given).toEqual([]);
  expect(ends.world.waiting()).toEqual([]);
  expect(person.sees("channel")).toEqual(before);
});

/** The same person's messages and their /ask, in one private chat whose computer is away. */
const bothWays = async () => {
  const ends = await bothEnds();
  const [writes, asks] = [WRITTEN.at(ends), atDiscord(ends, "command")];
  const linkId = await ends.link(writes, "own");
  return { ends, writes, asks, linkId };
};
const BEGUN = "(only you) New chat. What should Maple do?";

it("#5896: a late /ask for a new chat ends the question before it and leaves the one after it", async () => {
  const { ends, writes, asks } = await bothWays();
  ends.world.still();
  await ends.offline();
  await ends.passes(20_000);
  await writes.types("Is the door shut?", "own", { late: 10_000 });
  await ends.waits(1);
  await writes.types("Is the light on?");
  await ends.waits(2);
  await asks.types("new chat", "own", { late: 5_000 });
  await soon(() => expect(ends.world.waiting().filter(({ alone }) => alone)).toHaveLength(1));
  await ends.waits(2);
  await ends.online();
  await soon(() => expect(asks.sees().toSorted()).toEqual([BEGUN, ANSWER].toSorted()));
  await ends.quiet();
  expect(asks.sees().toSorted()).toEqual([BEGUN, ANSWER].toSorted());
  expect(ends.given).toHaveLength(1);
  expect((await ends.chats()).flat()).toEqual([
    expect.stringContaining("Is the light on?"),
    `bot: ${ANSWER}`,
  ]);
});

it("#5896: an /ask for a new chat ends the question sent before it, and none of another link", async () => {
  const { ends, writes, asks, linkId } = await bothWays();
  await ends.link(writes, "channel", "cedar");
  ends.world.still();
  await ends.offline();
  await ends.passes(20_000);
  await writes.types("Is the gate shut?", "channel", { late: 10_000 });
  await ends.waits(1);
  await writes.types("Is the light on?", "own", { late: 5_000 });
  await ends.waits(2);
  await asks.types("new chat");
  await soon(() => expect(ends.world.waiting()).toMatchObject([{}, { linkId, alone: true }]));
  expect(ends.world.waiting()[0]!.linkId).not.toBe(linkId);
  await ends.online();
  await soon(() => expect(asks.sees()).toEqual([BEGUN]));
  await soon(() => expect(writes.sees("channel")).toContain(WRITTEN.ready![0]));
  await ends.quiet();
  expect(asks.sees()).toEqual([BEGUN]);
  expect(ends.given).toHaveLength(1);
  expect((await ends.chats()).flat()).toEqual([
    expect.stringContaining("Is the gate shut?"),
    `bot: ${ANSWER}`,
  ]);
});

describe("a working line at Discord that the service never heard back about", () => {
  const { at, own, ready, working } = WRITTEN;
  type Turn = Ends["server"]["gateway"]["next"][number];
  /** A question whose working line `turn` happens to, with a bot that waits to answer. */
  const asks = async (where: "own" | "channel", turn: Turn) => {
    const ends = await bothEnds();
    const person = at(ends);
    const { gateway } = ends.server;
    const release = ends.holds(ANSWER);
    await ends.link(person, where);
    const before = person.sees(where);
    // In a channel the thread is opened first.
    if (where === "channel") gateway.next.push(null);
    gateway.next.push(turn);
    await person.types("Is the light on?", where);
    await soon(() => expect(gateway.next).toEqual([]));
    await soon(() => expect(ends.given).toHaveLength(1));
    const sees = (lines: string[]) =>
      soon(() => expect(person.sees(where).toSorted()).toEqual([...before, ...lines].toSorted()));
    /** The bot answers, and that or its card is all that stands there, also later. */
    const answers = async () => {
      release();
      const answer = where === "own" ? [own(ANSWER)] : ready!;
      await sees(answer);
      await ends.quiet();
      await ends.passes(5 * MINUTE);
      expect(person.sees(where).toSorted()).toEqual([...before, ...answer].toSorted());
    };
    const restarts = async () => {
      await ends.world.restart();
      for (const reachable of [false, true])
        await soon(() => expect(ends.engine.links()?.reachable).toBe(reachable));
      await soon(() => expect(ends.server.opened.at(-1)?.readyState).toBe(WebSocket.OPEN));
    };
    return { answers, ends, gateway, restarts, sees };
  };
  const held = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    onTestFinished(() => resolve());
    return { promise, resolve };
  };

  it.each(["own", "channel"] as const)(
    "#4187: the service stops while Discord's answer to the line is on its way, and only the bot's answer stands there (%s)",
    async (where) => {
      const { promise, resolve } = held();
      const { answers, restarts, sees } = await asks(where, promise);
      await sees(working[where]);
      await restarts();
      resolve();
      await answers();
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: Discord's answer to the line is lost, and only the bot's answer stands there (%s)",
    async (where) => {
      const { answers, sees } = await asks(where, "taken-and-gone");
      await sees(working[where]);
      await answers();
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: a line that never arrived leaves nothing beside the bot's answer (%s)",
    async (where) => {
      const { answers, gateway, sees } = await asks(where, "drop");
      await sees([]);
      await answers();
      // Asked for once more, with nobody's name.
      const lines = gateway.asked.filter(({ body }) => body.content === LINES.serverWorking());
      expect(lines).toHaveLength(1);
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: in a long run the line is found while Discord still knows it, and goes with the bot's answer (%s)",
    async (where) => {
      const { promise, resolve } = held();
      const { answers, ends, gateway, restarts, sees } = await asks(where, promise);
      await sees(working[where]);
      await restarts();
      resolve();
      await ends.passes(MINUTE + 1_000);
      gateway.forgets();
      await ends.passes(5 * MINUTE);
      await sees(working[where]);
      await answers();
    },
  );
});

/** All that stands in the channel and its threads, in no order: the two aren't one place. */
const stands = (person: ReturnType<typeof WRITTEN.at>, lines: string[]) =>
  soon(() => expect(person.sees("channel").toSorted()).toEqual(lines.toSorted()));

it("#5897: a new chat by mention shows only a fixed confirmation in the thread", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  await person.types("new chat", "channel");
  await stands(person, [...before, LINES.serverNewChat()]);
  await ends.quiet();
  expect(ends.given).toEqual([]);
});

it("#5897: when Discord refuses thread writes the answer waits in Clawtrate and only the permission notice appears", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const release = ends.holds(ANSWER);
  const { gateway } = ends.server;
  const denied = () => new Response("{}", { status: 403 });
  gateway.next.push(null, denied(), null, denied(), denied());
  await person.types("Is the light on?", "channel");
  const only = [...before, LINES.noThreadWrite()];
  await stands(person, only);
  release();
  await soon(() => expect(gateway.next).toEqual([]));
  await ends.world.host.settled();
  const text = underQuestion(ANSWER, "");
  expect(await ends.engine.waiting()).toMatchObject([{ reply: { text } }]);
  await stands(person, only);
});

it("#5897: a mention still gets a card and Post after sixteen quiet minutes", async () => {
  const ends = await bothEnds();
  const person = WRITTEN.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const release = ends.holds(ANSWER);
  await person.types("Is the light on?", "channel");
  await soon(() => expect(ends.given).toHaveLength(1));
  await ends.passes(16 * MINUTE);
  await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
  release();
  await stands(person, [...before, ...WRITTEN.ready!]);
  await person.presses("See it", "channel");
  await stands(person, [...before, ...WRITTEN.card(ANSWER)]);
  await person.presses("Post", "channel");
  await stands(person, [...before, ANSWER, POSTED]);
});
