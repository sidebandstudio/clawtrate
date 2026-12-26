// Slack, from what a person types to what they see: `chat-both-ends.ts`.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { soon } from "../../engine/test/chat-service-stand-in.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { ANSWER, MINUTE, SLACK, talks } from "./chat-both-ends.ts";
import { atSlack, bothEnds, chosen } from "./chat-ends.ts";
import { BOT } from "./stand-ins.ts";

talks(SLACK);

it("#4187: unlinked at Slack, the row stays until Slack confirms that the app's sign-in there ended", async () => {
  const ends = await bothEnds();
  const { engine, world } = ends;
  const linkId = await ends.link(atSlack(ends), "own");
  world.slack.next("auth.revoke", { status: 503 });
  await engine.call("unlink", { linkId });
  await soon(() => expect(world.slack.refused).toEqual(["auth.revoke"]));
  await world.host.settled();
  await soon(() => expect(engine.links()?.links).toMatchObject([{ trouble: "cleanup" }]));
  // The service tries again by itself.
  world.pass(2 * 60_000);
  await world.host.tick();
  await soon(() => expect(engine.links()?.links).toEqual([]));
  expect(world.slack.of("auth.revoke")).toHaveLength(1);
});

it("#4187: at Slack an answer full of signs fits in its posts, in the words its card showed", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  const { slack } = ends.world;
  const text = (method: string) => slack.of(method).map(({ body }) => String(body.text));
  await ends.link(person, "own");
  await ends.link(person, "channel");
  const before = text("chat.postMessage").length;
  ends.answer = () => "&".repeat(3_500);
  await person.types("Say it all.");
  const posted = () => text("chat.postMessage").slice(before);
  await soon(() => expect(posted().join("")).toBe("&amp;".repeat(3_500)));
  // The card is one text. Its answer goes in several.
  ends.answer = () => "a < b && c. ".repeat(300).trim();
  await person.types("And that?", "channel");
  await soon(() => expect(person.sees("channel").join()).toContain("[Post]"));
  const card = text("chat.postEphemeral").at(-1)!;
  const own = posted().length;
  await person.presses("Post", "channel");
  await soon(() => expect(posted().slice(own).join(" ")).toBe(card));
  expect(posted().length - own).toBeGreaterThan(1);
  for (const one of posted()) expect(one.length).toBeLessThanOrEqual(4_000);
});

describe("a channel at Slack, for someone whose direct messages are linked", () => {
  const CHANNEL = "C0GENERAL";
  const begins = async () => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const direct = await ends.link(person, "own");
    const asks = () =>
      ends.engine.call<{ request: string; url?: string }>("channel", { linkId: direct });
    const signedIn = () => ends.world.slack.of("oauth.v2.access").length;
    /** From the mention there to an answer that everyone in the channel reads. */
    const linksAndAnswers = async (request: string) => {
      await soon(() => expect(ends.engine.links()?.linking).toMatchObject({ step: "command" }));
      await person.chooses("channel");
      const place = await chosen(ends, request, CHANNEL);
      await ends.engine.call("confirm", { ...place, botId: "cedar", replaces: null });
      await soon(() =>
        expect(ends.engine.links()?.links).toMatchObject([
          { id: direct, botId: "maple", direct: true },
          { botId: "cedar", placeId: CHANNEL, direct: false },
        ]),
      );
      const before = person.sees("channel");
      expect(before).toEqual(["(only you) Go back to Clawtrate to finish linking this channel."]);
      await person.types("Is the light on?", "channel");
      const card = `(only you) ${ANSWER} [Only you can see this.] [Post] [Don't post]`;
      await soon(() => expect(person.sees("channel")).toEqual([...before, card]));
      await person.presses("Post", "channel");
      await soon(() => expect(person.sees("channel")).toEqual([...before, ANSWER]));
      expect(person.sees("own")).toEqual([]);
    };
    return { ends, person, direct, asks, signedIn, linksAndAnswers };
  };

  it("#4187: a mention there links it with no page to open, and the bot answers there", async () => {
    const { asks, linksAndAnswers, signedIn } = await begins();
    const asked = await asks();
    expect(asked).toEqual({ request: expect.any(String) });
    await linksAndAnswers(asked.request);
    expect(signedIn()).toBe(1);
  });

  it("#4187: where the service can't do that, Slack's page opens and the rest is the same", async () => {
    const { asks, ends, linksAndAnswers, person, signedIn } = await begins();
    const hold = vi.spyOn(InstallationRoom.prototype, "hold").mockResolvedValueOnce(false);
    onTestFinished(() => hold.mockRestore());
    const { request, url } = await asks();
    expect(ends.engine.links()?.linking).toEqual({ step: "browser", service: "slack" });
    await ends.engine.call("finish", { request, code: await person.opens!(url!) });
    await linksAndAnswers(request);
    expect(signedIn()).toBe(2);
  });

  it.each(["before the mention", "after it"])(
    "#4187: nothing is linked once the direct messages are unlinked meanwhile, %s",
    async (when) => {
      const { asks, direct, ends, person } = await begins();
      // With another link there Slack's sign-in stays, so the app still hears the mention.
      await ends.link(person, "other");
      const { request } = await asks();
      const said = ["(only you) Go back to Clawtrate to finish linking this channel."];
      if (when === "after it") {
        await person.chooses("channel");
        await chosen(ends, request, CHANNEL);
      }
      await ends.engine.call("unlink", { linkId: direct });
      await soon(() =>
        expect(ends.engine.links()?.linking).toMatchObject({ step: "ended", why: "refused" }),
      );
      const confirm = { request, placeId: CHANNEL, botId: "maple", replaces: null };
      await expect(ends.engine.call("confirm", confirm)).rejects.toThrow("can't be finished");
      await person.chooses("channel");
      expect(person.sees("channel")).toEqual([
        ...(when === "after it" ? said : []),
        "(only you) No bot of yours is linked here. You can link one in Clawtrate, in Settings.",
      ]);
      expect(ends.engine.links()?.links).toMatchObject([{ placeId: "C0OTHER" }]);
      expect(ends.given).toEqual([]);
    },
  );
});

describe("a bot that may read its linked Slack channel", () => {
  const ASKS = { channel: "[clawtrate: read channel]", thread: "[clawtrate: read thread]" };
  const HELD = "The lamp on the pier is violet.";
  const card = (text: string, note?: string) =>
    `(only you) ${text} [Only you can see this.${note ? ` ${note}` : ""}] [Post] [Don't post]`;

  const begins = async () => {
    const ends = await bothEnds({ reads: true });
    const { slack } = ends.world;
    slack.channels.set("C0GENERAL", { name: "general" });
    const person = atSlack(ends);
    const linkId = await ends.link(person, "channel");
    const { request, url } = await ends.engine.call<{ request: string; url: string }>("read", {
      linkId,
      on: true,
    });
    await ends.engine.call("finish", { request, code: await person.opens!(url) });
    await soon(() => expect(ends.engine.links()?.links[0]).toMatchObject({ read: "on" }));
    const before = person.sees("channel");
    /** Exactly these stand in the channel since. */
    const sees = (...lines: string[]) =>
      soon(() =>
        expect(person.sees("channel").toSorted()).toEqual([...before, ...lines].toSorted()),
      );
    /** Someone else writes there, a second after the last. */
    let count = 0;
    const began = ends.world.now() / 1000 - 1_000;
    const writes = (text: string, thread?: string): string => {
      const ts = (began + (count += 1)).toFixed(6);
      const all = slack.written.get("C0GENERAL") ?? [];
      const more = thread !== undefined && { thread_ts: thread };
      slack.written.set("C0GENERAL", [...all, { ts, user: "U0BEN", text, ...more }]);
      return ts;
    };
    const looked = () =>
      slack.calls.filter(({ method }) => /^conversations.(history|replies)/.test(method));
    /** The bot asks with this line until it is given messages. */
    const needs = (of: keyof typeof ASKS, text: string) => {
      ends.answer = (given) => (given.includes("<channel-messages>") ? text : ASKS[of]);
    };
    return { ends, looked, needs, person, sees, writes };
  };

  it("#4187: a question that needs the channel is answered from its last messages, and Slack is asked once", async () => {
    const { ends, looked, needs, person, sees, writes } = await begins();
    writes(HELD);
    needs("channel", "Violet.");
    await person.types("Which lamp?", "channel");
    await sees(card("Violet.", "Written after reading #general."));
    expect(looked().map(({ method }) => method)).toEqual(["conversations.history"]);
    expect(ends.given).toHaveLength(2);
    expect(ends.given[1]).toContain(HELD);
    expect(await ends.chats()).toEqual([["person: Which lamp?", "bot: Violet."]]);
    // Another one within the minute gets none of them, and an answer all the same.
    ends.answer = (given) =>
      given.includes("Again?") && ends.given.length < 4 ? ASKS.channel : "Later.";
    await person.types("Again?", "channel");
    await sees(card("Violet.", "Written after reading #general."), card("Later."));
    expect(looked()).toHaveLength(1);
    expect(ends.world.host.everything()).not.toContain(HELD);
    expect(ends.world.lines.join()).not.toContain(HELD);
  });

  it("#4187: a question that doesn't need the channel reads nothing", async () => {
    const { ends, looked, person, sees, writes } = await begins();
    writes(HELD);
    await person.types("Is the light on?", "channel");
    await sees(card(ANSWER));
    expect(looked()).toEqual([]);
    expect(ends.given).toHaveLength(1);
    expect(ends.given[0]).not.toContain(HELD);
  });

  it("#4187: only a question of the person who linked the channel has it read: nobody else's starts anything there", async () => {
    const { ends, looked, needs, person, sees, writes } = await begins();
    writes(HELD);
    needs("channel", "Violet.");
    const { post, event, mention } = ends.world;
    const asks = `<@${BOT}> Which lamp?`;
    expect((await post(event(mention(asks, {}, "U0BEN")))).status).toBe(200);
    const notTheirs =
      "(only you) No bot of yours is linked here. You can link one in Clawtrate, in Settings.";
    await sees(notTheirs);
    expect(ends.world.slack.of("chat.postEphemeral").at(-1)!.body).toMatchObject({ user: "U0BEN" });
    await ends.quiet();
    expect(ends.given).toEqual([]);
    expect(looked()).toEqual([]);

    await person.types("Which lamp?", "channel");
    await sees(notTheirs, card("Violet.", "Written after reading #general."));
    expect(looked()).toHaveLength(1);
  });

  it("#4187: a long thread is read from its beginning, and a later question there gets the newer part", async () => {
    const { ends, looked, needs, person, sees, writes } = await begins();
    const NOTE = "Written after reading this thread in #general.";
    writes("Elsewhere in the channel.");
    const thread = writes("Note 1.");
    for (let n = 2; n <= 17; n += 1) writes(`Note ${n}.`, thread);
    needs("thread", "Fifteen notes so far.");
    await person.types("What is this about?", "channel", { thread });
    await sees(card("Fifteen notes so far.", NOTE));
    const first = ends.given[1]!;
    expect(first.match(/Note \d+\./g)).toEqual(
      Array.from({ length: 15 }, (_, n) => `Note ${n + 1}.`),
    );
    expect(first).toContain("The thread goes on after these");
    expect(first).not.toContain("Elsewhere");

    await ends.passes(MINUTE + 1_000);
    await ends.quiet();
    needs("thread", "Two more.");
    await person.types("And the rest?", "channel", { thread });
    await sees(card("Fifteen notes so far.", NOTE), card("Two more.", NOTE));
    const second = ends.given[3]!;
    expect(second.match(/Note \d+\./g)).toEqual(["Note 16.", "Note 17."]);
    expect(second).not.toContain("The thread goes on");
    expect(new Set(looked().map(({ method }) => method))).toEqual(
      new Set(["conversations.replies"]),
    );
  });
});
