// Slack and Discord from what a person types to what they see, with both real ends (#4187): the
// channel service and its listener, and an engine. Only Slack, Discord and the bot's agent are
// stand-ins. Everything that stands in a place is compared, so a line too many fails as well.
import { describe, expect, it } from "vitest";
import { soon } from "../packages/engine/test/chat-service-stand-in.ts";
import { atDiscord, atSlack, bothEnds, type Ends, type Person, type Where } from "./chat-ends.ts";

const ANSWER = "The light is on.";
const PERSON = "<@800000000000000001>";
/** Each way to talk to the app, with how the same thing looks there. */
const WAYS: {
  name: string;
  at: (ends: Ends) => Person;
  /** Something said to the person in their own conversation. */
  own: (text: string) => string;
  /** While a bot works there. */
  working: Record<"own" | "channel", string[]>;
  /** An answer that waits for Post in a channel, once the person looks at it. */
  card: (text: string, note?: string) => string[];
  /** Before that, where looking takes a press. */
  ready?: string[];
  /** After Stop, in a channel. */
  stopped: string[];
  /** The post its file is in. */
  posted: string;
  /** After Don't post. */
  dont: string[];
  /** To someone whose last link is gone. At Slack the app's sign-in went with it, so nothing. */
  unlinked: string[];
}[] = [
  {
    name: "Slack",
    at: atSlack,
    own: (text) => text,
    working: { own: ["(working)"], channel: ["(working)"] },
    card: (text, note) => [
      `(only you) ${text} [Only you can see this.${note ? ` ${note}` : ""}] [Post] [Don't post]`,
    ],
    stopped: [],
    posted: "<https://team.slack.com/files/U0BOT/F0UP1/F0UP1.pdf|F0UP1.pdf>",
    dont: [],
    unlinked: [],
  },
  {
    name: "Discord's command",
    at: (ends) => atDiscord(ends, "command"),
    own: (text) => `(only you) ${text}`,
    working: { own: ["(only you) (thinking)"], channel: ["(only you) (thinking)"] },
    card: (text, note) => [`(only you) ${text}${note ? `\n-# ${note}` : ""} [Post] [Don't post]`],
    stopped: [],
    posted: "(plan.txt)",
    dont: [],
    unlinked: [
      "(only you) No bot of yours is linked here. You can link one in Clawtrate, in Settings.",
    ],
  },
  {
    name: "a message at Discord",
    at: (ends) => atDiscord(ends, "written"),
    own: (text) => text,
    working: { own: ["Maple is working on it. [Stop]"], channel: ["Working on it [Stop]"] },
    ready: [`The answer is ready. Only ${PERSON} can look at it first. [See it]`],
    card: (text, note) => [
      `The answer is ready. Only ${PERSON} can look at it first. [See it]`,
      `(only you) ${text}${note ? `\n-# ${note}` : ""} [Post] [Don't post]`,
    ],
    stopped: ["No answer was posted."],
    posted: "(plan.txt)",
    dont: ["No answer was posted."],
    unlinked: ["No bot of yours is linked here. You can link one in Clawtrate, in Settings."],
  },
];

describe.each(WAYS)("$name", ({ at, own, working, card, ready, posted, dont, unlinked }) => {
  const begins = async () => {
    const ends = await bothEnds();
    const person = at(ends);
    /** Waits until exactly this stands in the place. */
    const sees = (lines: string[], where: Where = "own") =>
      soon(() => expect(person.sees(where).toSorted()).toEqual(lines.toSorted()));
    /** From a question in the channel to the card with its answer. */
    const looks = async (lines: string[]) => {
      if (ready) {
        const all = (from: string[]) => from.filter((line) => line === ready[0]);
        await soon(() => expect(all(person.sees("channel"))).toEqual(all(lines)));
        await person.presses("See it", "channel");
      }
      await sees(lines, "channel");
    };
    return { ends, person, sees, looks };
  };

  it("#4187: a linked private conversation gets its answer, and the next message goes on with it", async () => {
    const { ends, person, sees } = await begins();
    await ends.link(person, "own");
    const thread = await person.types("Is the light on?");
    await sees([own(ANSWER)]);
    ends.answer = () => "The blue one.";
    await person.types("Which one?", "own", { thread });
    await sees([own(ANSWER), own("The blue one.")]);
    expect(await ends.chats()).toEqual([
      ["person: Is the light on?", `bot: ${ANSWER}`, "person: Which one?", "bot: The blue one."],
    ]);
  });

  it("#4187: in a linked channel only its person sees the answer, until they press Post", async () => {
    const { ends, person, sees, looks } = await begins();
    await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...before, ...card(ANSWER)]);
    await person.presses("Post", "channel");
    await sees([...before, ANSWER], "channel");
    expect(await ends.engine.waiting()).toEqual([]);
  });

  it("#4187: Don't post takes the answer away there, and it stays in Clawtrate", async () => {
    const { ends, person, sees, looks } = await begins();
    await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...before, ...card(ANSWER)]);
    await person.presses("Don't post", "channel");
    await sees([...before, ...dont], "channel");
    expect(await ends.chats()).toEqual([["person: Is the light on?", `bot: ${ANSWER}`]]);
    expect(await ends.engine.waiting()).toEqual([]);
  });

  it("#4187: a file goes in and one comes out, named on the card before Post", async () => {
    const { ends, person, sees, looks } = await begins();
    ends.answer = () => [
      { type: "pause", ms: 300 },
      { type: "say", pieces: ["Here it is."] },
    ];
    ends.hands = { "plan.txt": "Nine boats." };
    await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("What is in it?", "channel", { file: { name: "notes.txt", size: 5 } });
    await looks([...before, ...card("Here it is.", "With plan.txt.")]);
    expect(ends.given[0]).toContain("notes.txt");
    expect(ends.given[0]).not.toContain("couldn't get");
    expect(person.files()).toEqual([]);
    await person.presses("Post", "channel");
    await soon(() => expect(person.files()).toEqual(["plan.txt"]));
    await sees([...before, "Here it is.", posted], "channel");
  });

  it('#4187: "new chat" begins one, and the bot no longer knows what came before', async () => {
    const { ends, person, sees } = await begins();
    await ends.link(person, "own");
    const thread = await person.types("Is the light on?");
    await sees([own(ANSWER)]);
    await person.types("new chat", "own", { thread });
    await sees([own(ANSWER), own("New chat. What should Maple do?")]);
    await person.types("And the door?", "own", { thread });
    await soon(async () =>
      expect((await ends.chats()).toSorted()).toEqual([
        ["person: And the door?", `bot: ${ANSWER}`],
        ["person: Is the light on?", `bot: ${ANSWER}`],
      ]),
    );
    await sees([own(ANSWER), own("New chat. What should Maple do?"), own(ANSWER)]);
  });

  it("#4187: another bot takes the channel over, and the first one's answer goes nowhere", async () => {
    const { ends, person, sees, looks } = await begins();
    const first = await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...before, ...card(ANSWER)]);
    ends.answer = () => "Cedar says it is off.";
    await ends.link(person, "channel", "cedar", first);
    expect(ends.engine.links()?.links).toMatchObject([{ botId: "cedar", trouble: null }]);
    // No line there promises that answer any more.
    if (ready) await soon(() => expect(person.sees("channel")).not.toContain(ready[0]));
    if (ready) expect(person.sees("channel")).toContain(dont[0]);
    await person.presses("Post", "channel");
    await ends.world.host.settled();
    expect(person.sees("channel")).not.toContain(ANSWER);
    const now = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...now, ...card("Cedar says it is off.")]);
    await person.presses("Post", "channel");
    await sees([...now, "Cedar says it is off."], "channel");
  });

  it("#4187: another bot chosen in Clawtrate answers there from then on, and the first one's card posts nothing", async () => {
    const { ends, person, sees, looks } = await begins();
    const linkId = await ends.link(person, "channel");
    const before = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...before, ...card(ANSWER)]);
    ends.answer = () => "Cedar says it is off.";
    await ends.engine.call("bot", { linkId, was: "maple", botId: "cedar" });
    await person.presses("Post", "channel");
    await ends.world.host.settled();
    expect(person.sees("channel")).not.toContain(ANSWER);
    const now = person.sees("channel");
    await person.types("Is the light on?", "channel");
    await looks([...now, ...card("Cedar says it is off.")]);
    await person.presses("Post", "channel");
    await sees([...now, "Cedar says it is off."], "channel");
  });

  it("#4187: while a channel is being linked, using the app in another one changes nothing", async () => {
    const { ends, person, sees } = await begins();
    const { request, placeId } = await person.allows("channel");
    await person.chooses("other");
    await soon(() =>
      expect(ends.engine.links()?.linking).toMatchObject({ placeId, laterIgnored: true }),
    );
    await sees(
      ["(only you) You're already linking another channel. Finish or cancel that first."],
      "other",
    );
    await ends.engine.call("confirm", { request, placeId, botId: "maple", replaces: null });
    await soon(() => expect(ends.engine.links()?.links).toMatchObject([{ placeId }]));
  });

  it("#4187: once unlinked, a message there says so and starts nothing", async () => {
    const { ends, person, sees } = await begins();
    const linkId = await ends.link(person, "own");
    await ends.engine.call("unlink", { linkId });
    await soon(() => expect(ends.engine.links()?.links).toEqual([]));
    await person.types("Is the light on?");
    await ends.world.host.settled();
    await sees(unlinked);
    expect(ends.given).toEqual([]);
  });

  it("#4187: while its computer is away nothing runs, and it answers again once it is back", async () => {
    const { ends, person, sees } = await begins();
    await ends.link(person, "own");
    const { home } = ends.engine;
    await ends.away();
    const thread = await person.types("Is the light on?");
    const away =
      "Maple's computer can't be reached right now, so this won't run. Try again when it's awake.";
    await sees([own(away)]);
    await ends.start(home);
    await person.types("Is the light on now?", "own", { thread });
    await sees([own(away), own(ANSWER)]);
    expect(await ends.chats()).toEqual([["person: Is the light on now?", `bot: ${ANSWER}`]]);
  });

  it("#4187: the service starts again while the bot works, and the answer still comes, once", async () => {
    const { ends, person, sees } = await begins();
    ends.answer = () => [
      { type: "pause", ms: 600 },
      { type: "say", pieces: [ANSWER] },
    ];
    await ends.link(person, "own");
    await person.types("Is the light on?");
    await sees(working.own);
    await ends.world.restart();
    await sees([own(ANSWER)]);
    await ends.world.host.settled();
    expect(person.sees()).toEqual([own(ANSWER)]);
  });

  it("#4187: a message the service hears twice is answered once", async () => {
    const { ends, person, sees } = await begins();
    await ends.link(person, "own");
    const thread = await person.types("Is the light on?", "own", { again: true });
    await sees([own(ANSWER)]);
    await person.types("And now?", "own", { thread });
    await sees([own(ANSWER), own(ANSWER)]);
    expect(ends.given).toHaveLength(2);
  });
});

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

describe.each(WAYS.filter(({ name }) => name !== "Discord's command"))(
  "$name",
  ({ at, stopped, working }) => {
    it.each(["own", "channel"] as const)(
      "#4187: Stop ends a run while the bot works, and nothing comes of it (%s)",
      async (where) => {
        const ends = await bothEnds();
        const person = at(ends);
        ends.answer = () => [
          { type: "pause", ms: 60_000 },
          { type: "say", pieces: [ANSWER] },
        ];
        await ends.link(person, where);
        const before = person.sees(where);
        const thread = await person.types("Is the light on?", where);
        await soon(() =>
          expect(person.sees(where).toSorted()).toEqual([...before, ...working[where]].toSorted()),
        );
        await soon(() => expect(ends.given).toHaveLength(1));
        await person.stops!(thread, where);
        const after = where === "own" ? [] : [...before, ...stopped];
        await soon(() => expect(person.sees(where).toSorted()).toEqual(after.toSorted()));
        await soon(async () => {
          const [task] = ends.engine.tasks();
          const { turns } = await ends.engine.snapshot(task!.id);
          expect(turns).toMatchObject([{ status: "stopped" }]);
        });
      },
    );

    it("#4187: Stop while a file is on its way ends the message, and the next one runs", async () => {
      const ends = await bothEnds();
      const person = at(ends);
      await ends.link(person, "own");
      const release = person.holdsFiles();
      const thread = await person.types("What is in it?", "own", {
        file: { name: "notes.txt", size: 5 },
      });
      await soon(() => expect(person.sees()).toEqual(working.own));
      await person.stops!(thread);
      await soon(() => expect(person.sees()).toEqual([]));
      release();
      await person.types("Is the light on?", "own", { thread });
      await soon(() => expect(person.sees()).toEqual([ANSWER]));
      expect(ends.given).toHaveLength(1);
      expect(ends.given[0]).toContain("Is the light on?");
    });
  },
);
