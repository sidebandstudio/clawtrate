// A message at Discord, from what a person types to what they see: `chat-both-ends.ts`.
import { describe, expect, it, onTestFinished } from "vitest";
import { soon } from "../../engine/test/chat-service-stand-in.ts";
import { LINES } from "../src/words.ts";
import { ANSWER, MINUTE, talks, WRITTEN } from "./chat-both-ends.ts";
import { bothEnds, type Ends } from "./chat-ends.ts";

talks(WRITTEN);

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
