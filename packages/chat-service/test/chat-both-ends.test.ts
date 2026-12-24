// Slack and Discord from what a person types to what they see, with both real ends (#4187): the
// channel service and its listener, and an engine. Only Slack, Discord and the bot's agent are
// stand-ins. Everything that stands in a place is compared, so a line too many fails as well.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_GOT_MS } from "@clawtrate/core";
import type { ScriptStep } from "../../agents/src/index.ts";
import { soon, type Said } from "../../engine/test/chat-service-stand-in.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { LINES } from "../src/words.ts";
import {
  atDiscord,
  atSlack,
  bothEnds,
  chosen,
  type Ends,
  type Person,
  type Where,
} from "./chat-ends.ts";
import { CHANNEL as SERVER_CHANNEL } from "./listener/server.ts";
import { BOT } from "./stand-ins.ts";

const ANSWER = "The light is on.";
const PERSON = "<@800000000000000001>";
const SIGNED_OUT =
  "Maple couldn't answer because it's signed out. Sign in again in Clawtrate, then ask again.";
const UNLINKED = "No bot is linked here anymore. Link one in Clawtrate › Settings › Connections.";
const AWAY = "Maple's computer can't be reached right now. The answer comes when it's back.";
const AWAY_ALONE =
  "Maple's computer can't be reached right now. The answer comes when it's back, here or in Clawtrate.";
const CHANGED = "This stopped because the bot's settings here changed in Clawtrate. Ask again.";
const RESTARTED = "Maple couldn't finish this because Clawtrate restarted. Ask again.";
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
  /** After its engine stopped in the middle of the run and came back. */
  restarted: Record<"own" | "channel", string[]>;
  /** After a run whose agent program is signed out. */
  failed: Record<"own" | "channel", string[]>;
  /** After another bot was chosen for the place in Clawtrate while the first one worked. */
  changed: Record<"own" | "channel", string[]>;
  /** Once its engine has been gone for two minutes. */
  away: Record<"own" | "channel", string[]>;
  /** Of those, what still stands there once an answer or its card came. */
  stays: Record<"own" | "channel", string[]>;
  /** After an hour, once the engine is back with the answer. */
  late: string[];
  /** After its link ended while it was gone. */
  gone: string[];
  /** After Stop, in a channel. */
  stopped: string[];
  /** The post its file is in. */
  posted: string;
  /** After Don't post. */
  dont: string[];
  /** To someone whose last link is gone. At Slack that is said at once: the sign-in goes with it. */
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
    restarted: { own: [RESTARTED], channel: [`(only you) ${RESTARTED}`] },
    failed: { own: [SIGNED_OUT], channel: [`(only you) ${SIGNED_OUT}`] },
    changed: { own: [CHANGED], channel: [`(only you) ${CHANGED}`] },
    away: { own: [AWAY], channel: [`(only you) ${AWAY}`] },
    // Slack lets nobody take away what one person alone sees.
    stays: { own: [], channel: [`(only you) ${AWAY}`] },
    late: ["Maple's whole answer is in Clawtrate."],
    gone: [UNLINKED],
    stopped: [],
    posted: "<https://team.slack.com/files/U0BOT/F0UP1/F0UP1.pdf|F0UP1.pdf>",
    dont: [],
    unlinked: [UNLINKED],
  },
  {
    name: "Discord's command",
    at: (ends) => atDiscord(ends, "command"),
    own: (text) => `(only you) ${text}`,
    working: { own: ["(only you) (thinking)"], channel: ["(only you) (thinking)"] },
    card: (text, note) => [`(only you) ${text}${note ? `\n-# ${note}` : ""} [Post] [Don't post]`],
    restarted: { own: [`(only you) ${RESTARTED}`], channel: [`(only you) ${RESTARTED}`] },
    failed: { own: [`(only you) ${SIGNED_OUT}`], channel: [`(only you) ${SIGNED_OUT}`] },
    changed: { own: [`(only you) ${CHANGED}`], channel: [`(only you) ${CHANGED}`] },
    away: { own: [`(only you) ${AWAY_ALONE}`], channel: [`(only you) ${AWAY_ALONE}`] },
    stays: { own: [], channel: [] },
    // Discord takes nothing more for a command by then.
    late: [`(only you) ${AWAY_ALONE}`],
    gone: [`(only you) ${UNLINKED}`],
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
    restarted: { own: [RESTARTED], channel: ["Clawtrate couldn't answer this."] },
    failed: {
      own: [SIGNED_OUT],
      channel: [`Clawtrate couldn't answer this. ${PERSON} can see why in Clawtrate.`],
    },
    changed: { own: [CHANGED], channel: ["No answer was posted."] },
    away: {
      own: [AWAY],
      channel: ["Clawtrate can't answer this right now. The answer comes later."],
    },
    stays: { own: [], channel: [] },
    late: ["Maple's whole answer is in Clawtrate."],
    gone: [],
    stopped: ["No answer was posted."],
    posted: "(plan.txt)",
    dont: ["No answer was posted."],
    unlinked: ["No bot of yours is linked here. You can link one in Clawtrate, in Settings."],
  },
];

const MINUTE = 60_000;
/** The bot has its answer, wherever that can be read. */
const answered = (ends: Ends) =>
  soon(async () => expect((await ends.chats()).flat()).toContain(`bot: ${ANSWER}`));
/** A run that has said something, and goes on for longer than a test. */
const LONG_RUN: ScriptStep[] = [
  { type: "say", pieces: ["Looking."] },
  { type: "pause", ms: 60_000 },
];
const begun = (ends: Ends) =>
  soon(async () => expect((await ends.chats()).flat()).toContain("bot: Looking."));
/** A run that waits for its person's yes in Clawtrate. */
const ASKS: ScriptStep[] = [
  { type: "work", id: "page", kind: "tool_call", title: "WebFetch" },
  {
    type: "ask",
    id: "card-page",
    kind: "approval",
    prompt: "https://example.com",
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "tool", tool: "WebFetch" },
    itemId: "page",
  },
];
/** The one chat there is. */
const chatOf = async (ends: Ends) =>
  (await ends.engine.snapshot(ends.engine.tasks()[0]!.id)) as Awaited<
    ReturnType<Ends["engine"]["snapshot"]>
  > & { requests: { status: string }[] };
const stopped = (ends: Ends) =>
  soon(async () => expect((await chatOf(ends)).turns[0]).toMatchObject({ status: "stopped" }));

describe.each(WAYS)("$name", (way) => {
  const { at, own, working, card, ready, posted, dont, failed, restarted, unlinked } = way;
  const { away, changed, gone, late, stays } = way;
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

  it("#4187: once unlinked, its person reads so there, and a message starts nothing", async () => {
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
    const release = ends.holds(ANSWER);
    await ends.link(person, "own");
    await person.types("Is the light on?");
    await sees(working.own);
    await ends.world.restart();
    // The answer comes once the service is back. One already on its way is a check of its own.
    for (const reachable of [false, true])
      await soon(() => expect(ends.engine.links()?.reachable).toBe(reachable));
    release();
    await sees([own(ANSWER)]);
    await ends.world.host.settled();
    expect(person.sees()).toEqual([own(ANSWER)]);
  });

  it.each([
    ["before the service had it", "out"],
    ["after it was posted", "in"],
  ] as const)(
    "#5337: an answer whose line is cut %s is there once it is back, once, with nothing else",
    async (_, way) => {
      const { ends, person, sees } = await begins();
      const release = ends.holds(ANSWER);
      await ends.link(person, "own");
      await person.types("Is the light on?");
      await sees(working.own);
      await soon(() => expect(ends.given).toHaveLength(1));
      await ends.world.host.settled();
      ends.sticks(way);
      release();
      await answered(ends);
      if (way === "in") await soon(() => expect(person.sees()).toContain(own(ANSWER)));
      await ends.engine.waiting();
      await ends.offline();
      await ends.online();
      await sees([own(ANSWER)]);
      await ends.quiet();
      await ends.passes(5 * MINUTE);
      expect(person.sees()).toEqual([own(ANSWER)]);
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: its engine stops while the bot works, and the person reads once that they can ask again (%s)",
    async (where) => {
      const { ends, person, sees } = await begins();
      ends.answer = () => LONG_RUN;
      await ends.link(person, where);
      const before = person.sees(where);
      await person.types("Is the light on?", where);
      await sees([...before, ...working[where]], where);
      await begun(ends);
      // Told at the first start, and nothing new at the next. The question isn't answered again.
      for (const _ of ["first", "second"]) {
        await ends.start(await ends.cutOff());
        await sees([...before, ...restarted[where]], where);
        await ends.world.host.settled();
        expect(person.sees(where).toSorted()).toEqual([...before, ...restarted[where]].toSorted());
      }
      expect(ends.given).toHaveLength(1);
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: a run that fails says there what its person can do, and the next one answers (%s)",
    async (where) => {
      const { ends, person, sees } = await begins();
      const release = ends.holds([
        {
          type: "end",
          outcome: "failed",
          failure: { kind: "not_signed_in", message: "canary someone@example.com" },
        },
      ]);
      await ends.link(person, where);
      const before = person.sees(where);
      const thread = await person.types("Is the light on?", where);
      await sees([...before, ...working[where]], where);
      release();
      await sees([...before, ...failed[where]], where);
      await ends.world.host.settled();
      expect(person.sees(where).toSorted()).toEqual([...before, ...failed[where]].toSorted());
      expect(ends.world.host.everything()).not.toContain("canary");
      if (where === "channel") return;
      ends.answer = () => ANSWER;
      await person.types("Is the light on now?", where, { thread });
      await sees([...before, ...failed[where], own(ANSWER)], where);
    },
  );

  it.each(["own", "channel"] as const)(
    "#4187: a run that ends as its person chooses another bot says so there, and that one answers (%s)",
    async (where) => {
      const { ends, person, sees } = await begins();
      ends.answer = () => LONG_RUN;
      const linkId = await ends.link(person, where);
      const before = person.sees(where);
      const thread = await person.types("Is the light on?", where);
      await sees([...before, ...working[where]], where);
      await begun(ends);
      await ends.engine.call("bot", { linkId, was: "maple", botId: "cedar" });
      await sees([...before, ...changed[where]], where);
      await ends.world.host.settled();
      expect(person.sees(where).toSorted()).toEqual([...before, ...changed[where]].toSorted());
      if (where === "channel") return;
      ends.answer = () => ANSWER;
      await person.types("Is the light on now?", where, { thread });
      await sees([...before, ...changed[where], own(ANSWER)], where);
    },
  );

  /** Its computer goes while the bot works, and `ms` pass. */
  const goes = async (where: "own" | "channel", ms: number, answer: Said = ANSWER) => {
    const begun = await begins();
    const { ends, person, sees } = begun;
    const release = ends.holds(answer);
    const linkId = await ends.link(person, where);
    const before = person.sees(where);
    const thread = await person.types("Is the light on?", where);
    await sees([...before, ...working[where]], where);
    await soon(() => expect(ends.given).toHaveLength(1));
    await ends.world.host.settled();
    await ends.offline();
    release();
    await ends.passes(ms);
    return { ...begun, before, linkId, thread };
  };

  it("#4187: its computer is back within two minutes, and its person reads the answer and nothing else", async () => {
    const { ends, person, sees } = await goes("own", MINUTE);
    expect(person.sees()).toEqual(working.own);
    await ends.online();
    await sees([own(ANSWER)]);
    await ends.quiet();
    await ends.passes(5 * MINUTE);
    expect(person.sees()).toEqual([own(ANSWER)]);
  });

  it.each(["own", "channel"] as const)(
    "#4187: its computer is gone while the bot works, which its person reads once, and the answer comes when it is back (%s)",
    async (where) => {
      const { before, ends, person, sees, looks } = await goes(where, 2 * MINUTE);
      const gone = [...before, ...away[where]].toSorted();
      expect(person.sees(where).toSorted()).toEqual(gone);
      await answered(ends);
      await ends.passes(3 * MINUTE);
      expect(person.sees(where).toSorted()).toEqual(gone);
      await ends.online();
      if (where === "own") return sees([own(ANSWER)]);
      await looks([...before, ...stays[where], ...card(ANSWER)]);
      await person.presses("Post", "channel");
      await sees([...before, ...stays[where], ANSWER], where);
    },
  );

  it("#4187: its computer is back after an hour, and the person reads where the answer is", async () => {
    const { ends, person, sees } = await goes("own", 2 * MINUTE);
    await answered(ends);
    await ends.passes(60 * MINUTE);
    expect(person.sees()).toEqual(away.own);
    await ends.online();
    await sees(late);
    await ends.quiet();
    expect(person.sees()).toEqual(late);
  });

  it.each(["own", "channel"] as const)(
    "#4187: its computer started again while it was gone, and the person reads that they can ask again (%s)",
    async (where) => {
      const { before, ends, person, sees } = await goes(where, 2 * MINUTE, LONG_RUN);
      expect(person.sees(where).toSorted()).toEqual([...before, ...away[where]].toSorted());
      const home = await ends.cutOff();
      await ends.start(home, 2 * MINUTE);
      const after = [...before, ...stays[where], ...restarted[where]];
      await sees(after, where);
      await ends.quiet();
      await ends.passes(5 * MINUTE);
      expect(person.sees(where).toSorted()).toEqual(after.toSorted());
    },
  );

  describe("a question whose person read that it won't run", () => {
    const WONT =
      "Maple's computer can't be reached right now, so this won't run. Try again when it's awake.";
    const wont = (where: "own" | "channel"): string =>
      where === "own"
        ? own(WONT)
        : way.name === "a message at Discord"
          ? "Clawtrate couldn't answer this."
          : `(only you) ${WONT}`;
    /** Asks `text`, and nothing the engine says of it gets through until `arrives`. */
    const asks = async (
      where: "own" | "channel",
      said: Said,
      { ahead = 0, text = "Is the light on?" } = {},
    ) => {
      const begun = await begins();
      const { ends, looks, person, sees } = begun;
      const release = ends.holds(said);
      const linkId = await ends.link(person, where);
      if (said === ASKS) {
        await ends.engine.call("use", { linkId, on: true });
        await soon(() => expect(ends.engine.links()?.links[0]?.use).toBe("on"));
      }
      if (ahead > 0) {
        ends.engine.clock.advance(ahead);
        await ends.engine.waiting();
        await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
      }
      const before = person.sees(where);
      const arrives = ends.sticks("out");
      const thread = await person.types(text, where);
      if (text !== "new chat" && ahead === 0) await soon(() => expect(ends.given).toHaveLength(1));
      const lines = [...before, wont(where)];
      const reads = async () => {
        await sees(lines, where);
        await ends.world.host.settled();
      };
      const answers = async (words: string) => {
        lines.push(...(where === "own" ? [own(words)] : card(words)));
        if (where === "own") await sees(lines, where);
        else await looks(lines);
      };
      const only = async () => {
        await ends.quiet();
        expect(person.sees(where).toSorted()).toEqual(lines.toSorted());
      };
      /** Nothing of it comes any more, and the next question there is answered. */
      const stays = async () => {
        await only();
        ends.answer = () => "The blue one.";
        await person.types("Which one?", where, { thread });
        await answers("The blue one.");
        await only();
        await ends.passes(5 * MINUTE);
        await only();
      };
      return { ...begun, answers, arrives, lines, only, reads, release, stays, thread };
    };

    it.each(["own", "channel"] as const)(
      "#5338: reads no answer to it, though the bot had one right behind the engine's late word (%s)",
      async (where) => {
        const { arrives, ends, reads, release, stays } = await asks(where, ANSWER);
        release();
        await answered(ends);
        await reads();
        arrives();
        await stays();
      },
    );

    it.each([
      ["own", ""],
      ["channel", ""],
      ["own", ", and the service started again meanwhile"],
    ] as const)(
      "#5338: reads no answer to it when that is ready as the computer is back, with its word lost (%s%s)",
      async (where, again) => {
        const { ends, reads, release, stays } = await asks(where, ANSWER);
        await ends.offline();
        await reads();
        release();
        await answered(ends);
        if (again) await ends.world.restart();
        await ends.online();
        await stays();
      },
    );

    it.each(["works", "waits for a yes"] as const)(
      "#5338: has a run stopped that %s as the computer is back, with its word lost, and reads nothing of it",
      async (does) => {
        const { ends, reads, release, stays } = await asks(
          "own",
          does === "works" ? LONG_RUN : ASKS,
        );
        await ends.offline();
        await reads();
        release();
        if (does === "works") await begun(ends);
        else
          await soon(async () =>
            expect((await chatOf(ends)).requests).toMatchObject([{ status: "open" }]),
          );
        await ends.online();
        await stopped(ends);
        await stays();
      },
    );

    it("#5338: has its run stopped at once when the computer was back before that line", async () => {
      const { ends, only, reads, release } = await asks("own", LONG_RUN);
      await ends.blinks();
      release();
      await reads();
      await stopped(ends);
      await only();
    });

    it("#5338: reads the answer and no such line when that comes first, with the word of it lost", async () => {
      const { ends, person, release, sees } = await asks("own", ANSWER);
      await ends.blinks();
      release();
      await sees([own(ANSWER)]);
      await ends.quiet();
      expect(person.sees()).toEqual([own(ANSWER)]);
    });

    it.each(["own", "channel"] as const)(
      "#5338: sees the sign of the next question there until its answer, though the first one ends meanwhile (%s)",
      async (where) => {
        const first = await asks(where, LONG_RUN);
        const { arrives, ends, lines, person, sees, thread } = first;
        first.release();
        await first.reads();
        await stopped(ends);
        const release = ends.holds(ANSWER);
        await person.types("Is it on now?", where, { thread });
        const signed = [...lines, ...working[where]];
        await sees(signed, where);
        arrives();
        await soon(() => expect(ends.world.host.running()).toHaveLength(1));
        await ends.world.host.settled();
        expect(person.sees(where).toSorted()).toEqual(signed.toSorted());
        release();
        await first.answers(ANSWER);
        await first.only();
      },
    );

    it("#5338: reads no answer to a late one they started in Clawtrate, where it goes on", async () => {
      const { arrives, ends, only, reads, release } = await asks("own", ANSWER, {
        ahead: 11 * MINUTE,
      });
      const seq = await soon(async () => {
        const [one] = await ends.engine.waiting();
        expect(one).toMatchObject({ stands: "start" });
        return one!.seq;
      });
      await ends.engine.call("run", { seq });
      await reads();
      release();
      await answered(ends);
      arrives();
      await only();
      expect((await chatOf(ends)).turns).toMatchObject([{ status: "finished" }]);
    });

    it('#5338: reads no line of a "new chat" that came too late, and one that came in time leaves no sign', async () => {
      const { arrives, ends, lines, only, person, reads, sees, thread } = await asks(
        "own",
        ANSWER,
        { text: "new chat" },
      );
      await reads();
      arrives();
      await only();
      await person.types("new chat", "own", { thread });
      lines.push(own("New chat. What should Maple do?"));
      await sees(lines);
      await only();
      expect(ends.given).toEqual([]);
    });
  });

  describe("a press on Post or Don't post", () => {
    const WONT =
      "(only you) Maple's computer can't be reached right now, so this won't run. Try again when it's awake.";
    /** The address of a command goes with the engine that had it, and so does the way to post there. */
    const outlives = way.name !== "Discord's command";
    /** So does the address of what "See it" opened, which then stays as it is. */
    const strands = (shown: string[]) =>
      way.name === "a message at Discord"
        ? shown.filter((line) => line.startsWith("(only you)"))
        : [];
    /** An answer in the channel, whose person looks at its card. */
    const shows = async (hands: Record<string, string> = {}) => {
      const begun = await begins();
      const { ends, looks, person, sees } = begun;
      ends.hands = hands;
      if (hands["plan.txt"])
        ends.answer = () => [
          { type: "pause", ms: 300 },
          { type: "say", pieces: [ANSWER] },
        ];
      await ends.link(person, "channel");
      const lines = person.sees("channel");
      const thread = await person.types("Is the light on?", "channel");
      const shown = card(ANSWER, hands["plan.txt"] && "With plan.txt.");
      await looks([...lines, ...shown]);
      await ends.world.host.settled();
      const press = (label = "Post") => person.presses(label, "channel");
      const only = async (all: string[]) => {
        await sees(all, "channel");
        await ends.quiet();
        expect(person.sees("channel").toSorted()).toEqual(all.toSorted());
      };
      const stands = (all: string[]) =>
        soon(() => expect(ends.engine.links()?.waiting?.map((one) => one.stands)).toEqual(all));
      /** The service gives the press up, and the person reads that it won't run. */
      const givenUp = async () => {
        await sees([...lines, ...shown, WONT], "channel");
        lines.push(WONT);
        ends.world.pressMs = undefined;
      };
      const waits = async () => {
        await only([...lines, ...shown]);
        await stands(["post"]);
        expect(person.files()).toEqual([]);
      };
      /** The answer waits as before, and one more press posts it once. */
      const goes = async (left = lines) => {
        await waits();
        await press();
        await posted(left);
      };
      const posted = async (before = lines) => {
        await only([...before, ANSWER, ...(hands["plan.txt"] ? [way.posted] : [])]);
        await stands([]);
        expect(person.files()).toEqual(hands["plan.txt"] ? ["plan.txt"] : []);
      };
      return { ...begun, givenUp, goes, lines, only, posted, press, shown, stands, thread, waits };
    };

    it.each([
      ["Post", "in", {}],
      ["Post", "out", {}],
      ["Post", "out", { "plan.txt": "Nine boats." }],
      ["Don't post", "in", {}],
      ["Don't post", "out", {}],
    ] as [string, "in" | "out", Record<string, string>][])(
      "#5427: does nothing once its person read that it won't run, and Post works after that (%s, stuck on the way %s, %j)",
      async (label, stuck, hands) => {
        const { ends, givenUp, goes, press, stands } = await shows(hands);
        ends.world.pressMs = stuck === "in" ? 300 : 2_000;
        const arrives = ends.sticks(stuck);
        await press(label);
        if (stuck === "out") await stands(label === "Post" ? ["posting"] : []);
        await givenUp();
        arrives();
        await goes();
      },
    );

    it("#5427: is waited for longer than a question, and posts once with no other word", async () => {
      const { ends, lines, person, posted, press, shown } = await shows();
      const arrives = ends.sticks("in");
      await press();
      await new Promise((resolve) => setTimeout(resolve, CHAT_GOT_MS + 300));
      expect(person.sees("channel").toSorted()).toEqual([...lines, ...shown].toSorted());
      arrives();
      await posted();
    });

    it.each(["Post", "Don't post"])(
      "#5427: counts alone until something came of it, with Post pressed after it (%s)",
      async (first) => {
        const { ends, lines, only, posted, press, stands } = await shows();
        const arrives = ends.sticks("in");
        await press(first);
        await press();
        arrives();
        if (first === "Post") return posted();
        await stands([]);
        await only([...lines, ...dont]);
      },
    );

    const HOW = [
      ["away", {}],
      ["stuck on the way in", {}],
      ["stuck on the way out", {}],
      ["stuck on the way out", { "plan.txt": "Nine boats." }],
    ] as [string, Record<string, string>][];
    it.each(HOW)(
      "#5427: is given up by Don't post while the engine hasn't taken it (%s, %j)",
      async (how, hands) => {
        const { ends, lines, only, person, press, stands } = await shows(hands);
        if (how === "away") {
          await ends.offline();
          await press();
          await press("Don't post");
          await soon(() => expect(ends.world.host.inRooms().match(/"late:/g)).toHaveLength(2));
          await ends.online();
        } else {
          const arrives = ends.sticks(how === "stuck on the way in" ? "in" : "out");
          await press();
          if (how === "stuck on the way out") await stands(["posting"]);
          await press("Don't post");
          if (how === "stuck on the way out") await stands([]);
          else await soon(() => expect(ends.stuck()).toContain('"dont"'));
          arrives();
        }
        await stands([]);
        await only([...lines, ...dont]);
        expect(person.files()).toEqual([]);
      },
    );

    // A command has no Stop: only its person sees that the bot works.
    it.each(outlives ? HOW : [])(
      "#5427: is given up by Stop in its thread while the engine hasn't taken it, and Post works after it (%s, %j)",
      async (how, hands) => {
        const { ends, goes, lines, person, press, shown, stands, thread } = await shows(hands);
        // Something runs there too, as Discord has its Stop on the line of that.
        ends.hands = {};
        ends.answer = () => LONG_RUN;
        await person.types("And the door?", "channel", { thread });
        await begun(ends);
        await soon(() =>
          expect(person.sees("channel")).toHaveLength(lines.length + shown.length + 1),
        );
        await ends.world.host.settled();
        if (how === "away") {
          await ends.offline();
          await press();
          await person.stops!(thread, "channel");
          await soon(() => expect(person.sees("channel")).toContain(WONT));
          lines.push(WONT);
          await ends.online();
        } else {
          const arrives = ends.sticks(how === "stuck on the way in" ? "in" : "out");
          await press();
          if (how === "stuck on the way out") await stands(["posting"]);
          await person.stops!(thread, "channel");
          if (how === "stuck on the way out") await stands(["post"]);
          else await soon(() => expect(ends.stuck()).toContain('"stop"'));
          arrives();
        }
        lines.push(...way.stopped);
        await goes();
      },
    );

    it("#5427: is answered with nothing while no one can tell whether it got there, and Post works after it", async () => {
      const { ends, goes, press, waits } = await shows();
      ends.world.host.lost.add("deliver");
      await press();
      await waits();
      ends.world.host.lost.delete("deliver");
      await goes();
    });

    it("#5427: that got there is never said to have come to nothing, though no word of it came back", async () => {
      const { ends, posted, press } = await shows();
      ends.world.host.unanswered.add("deliver");
      await press();
      await posted();
    });

    it("#5427: is said once to have come to nothing, however often it was pressed", async () => {
      const { ends, givenUp, goes, press } = await shows();
      ends.world.pressMs = 1_000;
      const arrives = ends.sticks("in");
      await press();
      await press();
      await givenUp();
      arrives();
      await goes();
    });

    it("#5427: posts nothing beside the one after it, though the word of it comes after that one", async () => {
      const { ends, givenUp, posted, press, stands } = await shows();
      ends.world.pressMs = 2_000;
      const arrives = ends.sticks("out");
      await press();
      await stands(["posting"]);
      await givenUp();
      await stands(["post"]);
      await press();
      await stands(["posting"]);
      arrives();
      await posted();
    });

    it.each(["before", "after"])(
      "#5427: is over with the service starting again %s its person read that, and Post works after it",
      async (when) => {
        const { ends, givenUp, goes, press, stands } = await shows();
        if (when === "after") ends.world.pressMs = 2_000;
        const arrives = ends.sticks("out");
        await press();
        await stands(["posting"]);
        if (when === "after") await givenUp();
        await ends.world.restart();
        await soon(() => expect(ends.engine.links()?.reachable).toBe(false));
        arrives();
        await goes();
      },
    );

    it("#5427: is over with its engine starting again after its person read that, and Post works after it", async () => {
      const { ends, givenUp, goes, lines, press, shown, stands, waits } = await shows();
      ends.world.pressMs = 2_000;
      ends.sticks("out");
      await press();
      await stands(["posting"]);
      await givenUp();
      const home = await ends.cutOff();
      ends.unsticks();
      await ends.start(home);
      await (outlives ? goes([...lines, ...strands(shown)]) : waits());
    });

    it.each([
      "was cut",
      "began only then",
      ...(outlives ? ["was cut with the engine's own end"] : []),
    ])("#5427: posts once when the line to its engine %s and is there in time", async (how) => {
      const { ends, lines, posted, press, shown, stands } = await shows();
      if (how === "began only then") {
        await ends.offline();
        await press();
        await ends.online();
        return posted();
      }
      ends.sticks("out");
      await press();
      await stands(["posting"]);
      if (how === "was cut") {
        await ends.blinks();
        return posted();
      }
      const home = await ends.cutOff();
      ends.unsticks();
      await ends.start(home);
      await posted([...lines, ...strands(shown)]);
    });
  });

  it("#4187: its person unlinks it while its computer is gone, and no line there promises an answer any more", async () => {
    const { ends, linkId, person, sees } = await goes("own", 2 * MINUTE);
    expect(person.sees()).toEqual(away.own);
    await ends.engine.call("unlink", { linkId });
    await ends.online();
    await soon(() => expect(ends.engine.links()?.links).toEqual([]));
    await sees(gone);
    await ends.passes(5 * MINUTE);
    expect(person.sees()).toEqual(gone);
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

// Discord's command has no Stop.
it.each(
  WAYS.filter(({ name }) => name !== "Discord's command").flatMap((way) => [
    { ...way, after: "", again: false },
    { ...way, after: ", after the service started again", again: true },
  ]),
)(
  "#4187: what its person stops while its computer is gone is over, though the bot had its answer ($name$after)",
  async ({ again, at, own, working }) => {
    const ends = await bothEnds();
    const person = at(ends);
    const release = ends.holds(ANSWER);
    await ends.link(person, "own");
    const thread = await person.types("Is the light on?");
    await soon(() => expect(person.sees()).toEqual(working.own));
    await soon(() => expect(ends.given).toHaveLength(1));
    await ends.world.host.settled();
    if (again) {
      await ends.world.restart();
      for (const reachable of [false, true])
        await soon(() => expect(ends.engine.links()?.reachable).toBe(reachable));
    }
    await ends.offline();
    await person.stops!(thread);
    release();
    await answered(ends);
    // Said to who pressed it, and no word of an answer that comes.
    const stopped = [
      "Maple's computer can't be reached right now, so this won't run. Try again when it's awake.",
    ];
    const words = () => person.sees().map((line) => line.replace("(only you) ", ""));
    await soon(() => expect(words()).toEqual(stopped));
    await ends.world.restart();
    await ends.passes(5 * MINUTE);
    expect(words()).toEqual(stopped);
    await ends.online();
    await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
    ends.answer = () => "It is.";
    await person.types("Is the light on now?");
    await soon(() => expect(words().toSorted()).toEqual([...stopped, own("It is.")].toSorted()));
    await ends.world.host.settled();
    expect(words()).not.toContain(ANSWER);
  },
  40_000,
);

it.each(WAYS.filter(({ name }) => name !== "Discord's command"))(
  "#4187: what its person stopped as its engine stopped too is only over ($name)",
  async ({ at, own }) => {
    const ends = await bothEnds();
    const person = at(ends);
    ends.answer = () => LONG_RUN;
    await ends.link(person, "own");
    const thread = await person.types("Is the light on?");
    await begun(ends);
    const home = await ends.cutOff();
    await person.stops!(thread);
    await ends.world.host.settled();
    await ends.world.restart();
    const after = person.sees();
    await ends.start(home);
    ends.answer = () => ANSWER;
    // Whatever was to be said of the old question has been, once a new one is answered.
    await person.types("Is the light on now?");
    const since = () => person.sees().filter((line) => !after.includes(line));
    await soon(() => expect(since()).toEqual([own(ANSWER)]));
    await ends.world.host.settled();
    expect(since()).toEqual([own(ANSWER)]);
  },
);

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

it.each(["by the command alone", "over Discord's page where the service refuses"])(
  "#5460: with direct messages in Discord linked, a channel is linked too and answers there: %s",
  async (way) => {
    const refuses = way !== "by the command alone";
    const ends = await bothEnds();
    const { engine, world } = ends;
    const person = atDiscord(ends, "command");
    const direct = await ends.link(person, "own");
    const signIns = () =>
      world.discord.calls.filter(({ call }) => call === "POST /oauth2/token").length;
    if (refuses) {
      const hold = vi.spyOn(InstallationRoom.prototype, "hold").mockResolvedValueOnce(false);
      onTestFinished(() => hold.mockRestore());
    }
    const { request, url } = await engine.call<{ request: string; url?: string }>("channel", {
      linkId: direct,
    });
    expect(url === undefined).toBe(!refuses);
    if (refuses) {
      expect(engine.links()?.linking).toEqual({ step: "browser", service: "discord" });
      await engine.call("finish", { request, code: await person.opens!(url!) });
    }
    await soon(() =>
      expect(engine.links()?.linking).toMatchObject({ step: "command", service: "discord" }),
    );
    await person.chooses("channel");
    const place = await chosen(ends, request, SERVER_CHANNEL);
    expect(engine.links()?.links).toHaveLength(1);
    await engine.call("confirm", { ...place, botId: "cedar", replaces: null });
    await soon(() =>
      expect(engine.links()?.links).toMatchObject([
        { id: direct, botId: "maple", direct: true },
        { botId: "cedar", placeId: SERVER_CHANNEL, direct: false },
      ]),
    );
    expect(signIns()).toBe(refuses ? 2 : 1);
    const before = ["(only you) Go back to Clawtrate to finish linking this channel."];
    await person.types("Is the light on?", "channel");
    const card = `(only you) ${ANSWER} [Post] [Don't post]`;
    await soon(() => expect(person.sees("channel")).toEqual([...before, card]));
    await person.types("Is the light on?");
    await soon(() => expect(person.sees()).toEqual([`(only you) ${ANSWER}`]));
  },
);

describe("a working line at Discord that the service never heard back about", () => {
  const { at, own, ready, working } = WAYS.find(({ name }) => name === "a message at Discord")!;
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
