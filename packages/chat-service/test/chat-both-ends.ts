// Slack and Discord from what a person types to what they see, with both real ends (#4187): the
// channel service and its listener, and an engine. Only Slack, Discord and the bot's agent are
// stand-ins. Everything that stands in a place is compared, so a line too many fails as well.
// Each way to talk to the app has a test file of its own, `chat-both-ends-*.test.ts`, so they run
// side by side.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_GOT_MS, CHAT_PROTOCOL } from "@clawtrate/core";
import type { ScriptStep } from "../../agents/src/index.ts";
import { soon, type Said } from "../../engine/test/chat-service-stand-in.ts";
import { declined } from "./world.ts";
import { countAwake } from "./awake.ts";
import { atDiscord, atSlack, bothEnds, type Ends, type Person, type Where } from "./chat-ends.ts";

countAwake();

export const ANSWER = "The light is on.";
export const POSTED = "(only you) Posted in this channel.";
const PERSON = "<@800000000000000001>";
const SIGNED_OUT =
  "Maple couldn't answer because it's signed out. Sign in again in Clawtrate, then ask again.";
const UNLINKED = "No bot is linked here anymore. [Open Clawtrate]";
const HELD =
  "Maple's computer can't be reached right now. If it's back within two minutes, the answer comes here.";
const WONT =
  "Maple's computer can't be reached right now, so this won't run. Try again when it's awake.";
const OUTDATED =
  "Maple's computer needs an update of Clawtrate before it can answer here. Update it there, then ask again.";
const AWAY =
  "Maple's computer can't be reached right now. If it's back within a day, the answer comes here or in Clawtrate.";
const CHANGED = "This stopped because the bot's settings here changed in Clawtrate. Ask again.";
const RESTARTED = "Maple couldn't finish this because Clawtrate restarted. Ask again.";
/** A way to talk to the app, with how the same thing looks there. */
export interface Way {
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
  /** While a question waits for its computer, after ten seconds. */
  held: Record<"own" | "channel", string[]>;
  /** Of those, what still stands there after it. */
  heldStays: Record<"own" | "channel", string[]>;
  /** What a question comes to whose computer wasn't back in time. */
  wont: Record<"own" | "channel", string>;
  /** Once its engine has been gone for two minutes. */
  away: Record<"own" | "channel", string[]>;
  /** Of those, what still stands there once an answer or its card came. */
  stays: Record<"own" | "channel", string[]>;
  /** After an hour, once the engine is back with the answer. */
  late: string[];
  /** After its link ended while it was gone. */
  gone: string[];
  /** After Stop. */
  stopped: Record<"own" | "channel", string[]>;
  /** The post its file is in. */
  posted: string;
  /** After Don't post. */
  dont: string[];
  /** To someone whose last link is gone. At Slack that is said at once: the sign-in goes with it. */
  unlinked: string[];
}

export const [SLACK, COMMAND, WRITTEN]: readonly [Way, Way, Way] = [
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
    held: { own: [HELD], channel: [`(only you) ${HELD}`] },
    heldStays: { own: [], channel: [`(only you) ${HELD}`] },
    wont: { own: WONT, channel: `(only you) ${WONT}` },
    away: { own: [AWAY], channel: [`(only you) ${AWAY}`] },
    // Slack lets nobody take away what one person alone sees.
    stays: { own: [], channel: [`(only you) ${AWAY}`] },
    late: ["Maple's whole answer is in Clawtrate."],
    gone: [UNLINKED],
    stopped: { own: ["Stopped."], channel: ["(only you) Stopped."] },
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
    held: { own: [`(only you) ${HELD}`], channel: [`(only you) ${HELD}`] },
    heldStays: { own: [], channel: [] },
    wont: { own: `(only you) ${WONT}`, channel: `(only you) ${WONT}` },
    away: { own: [`(only you) ${AWAY}`], channel: [`(only you) ${AWAY}`] },
    stays: { own: [], channel: [] },
    // Discord takes nothing more for a command by then.
    late: [`(only you) ${AWAY}`],
    gone: [`(only you) ${UNLINKED}`],
    stopped: { own: [], channel: [] },
    posted: "(plan.txt)",
    dont: [],
    unlinked: ["(only you) No bot of yours is linked here. [Open Clawtrate]"],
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
    held: { own: [`${HELD} [Stop]`], channel: ["Working on it [Stop]"] },
    heldStays: { own: [], channel: [] },
    wont: { own: WONT, channel: "Clawtrate couldn't answer this." },
    away: {
      own: [AWAY],
      channel: ["Clawtrate can't answer this right now. The answer comes later."],
    },
    stays: { own: [], channel: [] },
    late: ["Maple's whole answer is in Clawtrate."],
    gone: [],
    stopped: { own: [], channel: ["No answer was posted."] },
    posted: "(plan.txt)",
    dont: ["No answer was posted."],
    unlinked: ["No bot of yours is linked here. [Open Clawtrate]"],
  },
];

export const MINUTE = 60_000;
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

/** Lose just the first few calls to deliver, or their answers. */
function loseDeliveries(set: Set<string>, howMany: number) {
  let attempts = 0;
  const has = set.has.bind(set);
  const spy = vi
    .spyOn(set, "has")
    .mockImplementation((name) => (name === "deliver" ? (attempts += 1) <= howMany : has(name)));
  onTestFinished(() => {
    spy.mockRestore();
  });
  return () => attempts;
}

/** Everything that holds for each way. */
export function talks(way: Way): void {
  // Discord's command has no Stop.
  const stops = way === COMMAND ? [] : [way];

  describe(way.name, () => {
    const { at, own, working, card, ready, posted, dont, failed, restarted, unlinked } = way;
    const { away, changed, gone, held, heldStays, late, stays, wont } = way;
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

    if (way !== WRITTEN) {
      it("#9167: declining in the browser ends linking in Clawtrate with no press there, and the person can start again at once", async () => {
        const {
          ends: { engine, world },
          person,
        } = await begins();
        const { service } = person;
        const { url, request } = await engine.call<{ url: string; request: string }>("start", {
          service,
        });
        const { there, cookie } = await world.open(url);
        const state = there!.searchParams.get("state")!;
        const query = new URLSearchParams({ error: "access_denied", state });
        const finish = await declined(await world.get(`/${service}/return?${query}`, { cookie }));
        expect(finish.request).toBe(request);
        await soon(() =>
          expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "cancelled" }),
        );
        expect(engine.links()?.links).toEqual([]);
        // The button on that page brings Clawtrate forward and changes nothing.
        await expect(engine.call("finish", finish)).rejects.toThrow("can't be finished");
        expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "cancelled" });
        await person.allows("own");
      });
    }

    it.each(["own", "channel"] as const)(
      "#5896: a question whose first handoff answer is lost runs once and gets one reply (%s)",
      async (where) => {
        const { ends, person, sees, looks } = await begins();
        await ends.link(person, where);
        const before = person.sees(where);
        const release = ends.holds(ANSWER);
        const attempts = loseDeliveries(ends.world.host.unanswered, 1);
        await person.types("Is the light on?", where);
        await soon(() => expect(attempts()).toBe(2));
        await soon(() => expect(ends.given).toHaveLength(1));
        release();
        if (where === "channel") {
          await looks([...before, ...card(ANSWER)]);
          expect(await ends.engine.waiting()).toHaveLength(1);
          expect(person.sees(where)).not.toContain(ANSWER);
          await person.presses("Post", where);
        }
        const after = [...before, ...(where === "own" ? [own(ANSWER)] : [ANSWER, POSTED])];
        await sees(after, where);
        await ends.quiet();
        expect(person.sees(where).toSorted()).toEqual(after.toSorted());
        expect(ends.given).toHaveLength(1);
        expect((await chatOf(ends)).turns).toHaveLength(1);
        expect(ends.world.slack.calls.map(({ body }) => body.text)).not.toContain(WONT);
      },
    );

    it("#5896: a question is handed over at most twice when its room is unreachable", async () => {
      const { ends, person, sees } = await begins();
      await ends.link(person, "own");
      const attempts = loseDeliveries(ends.world.host.lost, 3);
      await person.types("Is the light on?");
      await sees([wont.own]);
      await ends.quiet();
      expect(attempts()).toBe(2);
      expect(ends.given).toEqual([]);
    });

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

    // Each command has an answer, and so a sign, of its own.
    if (way !== COMMAND) {
      it.each(["own", "channel"] as const)(
        "#8589: a second question in a thread shows as at work until its answer, also once the first has its own (%s)",
        async (where) => {
          const { ends, person, sees } = await begins();
          await ends.link(person, where);
          const before = person.sees(where);
          const first = ends.holds(ANSWER);
          const thread = await person.types("Is the light on?", where);
          await soon(() => expect(ends.given).toHaveLength(1));
          const second = ends.holds("The blue one.");
          await person.types("Which one?", where, { thread });
          await soon(async () => expect((await ends.chats()).flat()).toHaveLength(2));
          await ends.passes(1_000);
          expect(person.sees(where).toSorted()).toEqual([...before, ...working[where]].toSorted());
          first();
          const answer = where === "own" ? [own(ANSWER)] : (ready ?? card(ANSWER));
          await soon(() => expect(ends.given).toHaveLength(2));
          await ends.passes(5_000);
          await sees([...before, ...answer, ...working[where]], where);
          second();
          const next = where === "own" ? ["The blue one."] : (ready ?? card("The blue one."));
          await sees([...before, ...answer, ...next], where);
        },
      );

      it("#8589: a question that waits for its person's yes says so also below their next message", async () => {
        const { ends, person, sees } = await begins();
        const linkId = await ends.link(person, "own");
        await ends.engine.call("use", { linkId, on: true });
        ends.answer = () => ASKS;
        const thread = await person.types("Is the light on?");
        const waits = "Maple is waiting for you in Clawtrate. [Open Clawtrate]";
        await sees([waits]);
        await person.types("Hello?", "own", { thread });
        await soon(async () => expect((await ends.chats()).flat()).toContain("person: Hello?"));
        await ends.passes(1_000);
        await sees([waits]);
      });
    }

    it("#4187: in a linked channel only its person sees the answer, until they press Post", async () => {
      const { ends, person, sees, looks } = await begins();
      await ends.link(person, "channel");
      const before = person.sees("channel");
      await person.types("Is the light on?", "channel");
      await looks([...before, ...card(ANSWER)]);
      await person.presses("Post", "channel");
      await sees([...before, ANSWER, POSTED], "channel");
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
      await sees([...before, "Here it is.", posted, POSTED], "channel");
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
      // Discord takes its card away. At Slack that stands until it is pressed, and posts nothing.
      if (person.service === "slack") await person.presses("Post", "channel");
      else await soon(() => expect(person.sees("channel").join()).not.toContain("[Post]"));
      await ends.world.host.settled();
      expect(person.sees("channel")).not.toContain(ANSWER);
      const now = person.sees("channel");
      await person.types("Is the light on?", "channel");
      await looks([...now, ...card("Cedar says it is off.")]);
      await person.presses("Post", "channel");
      await sees([...now, "Cedar says it is off.", POSTED], "channel");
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
      await sees([...now, "Cedar says it is off.", POSTED], "channel");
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
      await ends.waits(1);
      await ends.alone(2 * MINUTE);
      await sees([wont.own]);
      await ends.start(home, 2 * MINUTE);
      await person.types("Is the light on now?", "own", { thread });
      await sees([wont.own, own(ANSWER)]);
      expect(await ends.chats()).toEqual([["person: Is the light on now?", `bot: ${ANSWER}`]]);
    });

    /** What stands there, in the place of what it comes to when its computer isn't back in time. */
    const tooOld = (where: "own" | "channel") => wont[where].replace(WONT, OUTDATED);

    it.each(["own", "channel"] as const)(
      "#5859: an engine too old for the service is said there at once to need an update, and answers after it (%s)",
      async (where) => {
        const { ends, person, sees, looks } = await begins();
        await ends.link(person, where);
        const before = person.sees(where);
        ends.world.protocol = CHAT_PROTOCOL + 1;
        await ends.offline();
        await ends.online();
        await soon(() =>
          expect(ends.engine.links()).toMatchObject({ reachable: false, outdated: true }),
        );
        const thread = await person.types("Is the light on?", where);
        await sees([...before, tooOld(where)], where);
        await ends.world.host.settled();
        expect(ends.world.waiting()).toEqual([]);
        expect(ends.given).toEqual([]);
        ends.world.protocol = undefined;
        await ends.online();
        await ends.quiet();
        expect(ends.engine.links()).not.toHaveProperty("outdated");
        await person.types("Is the light on now?", where, where === "own" ? { thread } : {});
        if (where === "own") await sees([tooOld(where), own(ANSWER)]);
        else await looks([...before, tooOld(where), ...card(ANSWER)]);
        expect(ends.given).toHaveLength(1);
      },
    );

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
          expect(person.sees(where).toSorted()).toEqual(
            [...before, ...restarted[where]].toSorted(),
          );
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
        await sees([...before, ...stays[where], ANSWER, POSTED], where);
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

    describe("a question whose computer can't be reached", () => {
      /** Asks while its computer is gone. */
      const asks = async (where: "own" | "channel", text = "Is the light on?") => {
        const begun = await begins();
        const { ends, looks, person, sees } = begun;
        const linkId = await ends.link(person, where);
        const before = person.sees(where);
        ends.world.still();
        await ends.offline();
        const thread = await person.types(text, where);
        await ends.waits(1);
        await sees([...before, ...working[where]], where);
        /** These alone stand there beside what was there before, also later. */
        const only = async (...lines: string[]) => {
          await sees([...before, ...lines], where);
          await ends.quiet();
          expect(ends.world.waiting()).toEqual([]);
          expect(person.sees(where).toSorted()).toEqual([...before, ...lines].toSorted());
        };
        const answers = async (...stays: string[]) => {
          if (where === "own") return only(...stays, own(ANSWER));
          await looks([...before, ...stays, ...card(ANSWER)]);
          await only(...stays, ...card(ANSWER));
        };
        const shows = (...lines: string[]) =>
          expect(person.sees(where).toSorted()).toEqual([...before, ...lines].toSorted());
        return { ...begun, answers, before, linkId, only, shows, thread };
      };

      it.each([
        [1, "own"],
        [9, "own"],
        [9, "channel"],
        [119, "own"],
        [119, "channel"],
      ] as const)(
        "#5721: is answered there, once, when that is back after %i seconds (%s)",
        async (seconds, where) => {
          const { answers, ends, shows } = await asks(where);
          await ends.passes(seconds * 1_000);
          shows(...(seconds < 10 ? working : held)[where]);
          await ends.online();
          await answers(...(seconds < 10 ? [] : heldStays[where]));
          await ends.passes(5 * MINUTE);
          await ends.quiet();
          expect(ends.given).toHaveLength(1);
          expect(await ends.chats()).toEqual([["person: Is the light on?", `bot: ${ANSWER}`]]);
        },
      );

      it.each(["own", "channel"] as const)(
        "#5721: is said not to run in the place of the line before when that is back after 121 seconds, and never does (%s)",
        async (where) => {
          const { ends, only, person, shows, thread } = await asks(where);
          await ends.passes(30_000);
          shows(...held[where]);
          await ends.passes(91_000);
          const over = [...heldStays[where], wont[where]];
          shows(...over);
          await ends.online();
          await only(...over);
          expect(ends.given).toEqual([]);
          if (where === "channel") return;
          await person.types("And now?", where, { thread });
          await only(...over, own(ANSWER));
          expect(await ends.chats()).toEqual([["person: And now?", `bot: ${ANSWER}`]]);
        },
      );

      it.each([
        ["before its engine had it", "in"],
        ["after its engine had it", "out"],
      ] as const)("#5721: is answered once when the line was cut %s", async (_, stuck) => {
        const { ends, person, sees } = await begins();
        const release = ends.holds(ANSWER);
        await ends.link(person, "own");
        ends.sticks(stuck);
        await person.types("Is the light on?");
        if (stuck === "out") await soon(() => expect(ends.given).toHaveLength(1));
        else await soon(() => expect(ends.stuck()).toContain("Is the light on?"));
        await ends.blinks();
        await ends.blinks();
        await soon(() => expect(ends.given).toHaveLength(1));
        release();
        await sees([own(ANSWER)]);
        await ends.quiet();
        await ends.passes(5 * MINUTE);
        await ends.quiet();
        expect(person.sees()).toEqual([own(ANSWER)]);
        expect(ends.given).toHaveLength(1);
      });

      it.each(["own", "channel"] as const)(
        "#5859: is said to need an update there once that comes back too old, and never runs (%s)",
        async (where) => {
          const { before, ends, person, sees, shows } = await asks(where);
          await ends.passes(30_000);
          shows(...held[where]);
          ends.world.protocol = CHAT_PROTOCOL + 1;
          await ends.online();
          await ends.waits(0);
          const over = [...heldStays[where], tooOld(where)];
          await sees([...before, ...over], where);
          await ends.passes(5 * MINUTE);
          expect(person.sees(where).toSorted()).toEqual([...before, ...over].toSorted());
          ends.world.protocol = undefined;
          await ends.online();
          await ends.quiet();
          expect(ends.given).toEqual([]);
        },
      );

      it("#5721: is answered once when that goes again right after it was back", async () => {
        const { ends, only } = await asks("own");
        const release = ends.holds(ANSWER);
        await ends.passes(20_000);
        await ends.online();
        await soon(() => expect(ends.given).toHaveLength(1));
        await ends.offline();
        await ends.passes(20_000);
        await ends.online();
        release();
        await only(own(ANSWER));
        expect(ends.given).toHaveLength(1);
      });

      it("#5721: comes before the next one there, and both before one asked once that is back", async () => {
        const { ends, person, sees, thread } = await asks("own", "The first?");
        ends.answer = (given) => /The \w+\?/.exec(given.slice(given.lastIndexOf("The ")))![0];
        await person.types("The second?", "own", { thread });
        await ends.waits(2);
        await ends.online();
        await person.types("The third?", "own", { thread });
        const all = ["The first?", "The second?", "The third?"];
        await sees(all.map(own));
        await ends.quiet();
        const [chat] = await ends.chats();
        const asked = chat!.filter((line) => line.startsWith("person: "));
        expect(asked).toEqual(all.map((text) => `person: ${text}`));
        expect(person.sees()).toEqual(all.map(own));
      });

      it.each(way === COMMAND ? [] : ([1, 30] as const))(
        "#5721: is never handed over once its person deleted it, and leaves nothing there (after %i seconds)",
        async (seconds) => {
          const { ends, only, person, sees } = await asks("own");
          await ends.passes(seconds * 1_000);
          await person.deletes!();
          await sees([]);
          await ends.waits(0);
          await ends.online();
          await only();
          expect(ends.given).toEqual([]);
        },
      );

      it.each(way === COMMAND ? [] : (["own", "channel"] as const))(
        "#5721: is over once its person stopped it (%s)",
        async (where) => {
          const { ends, only, person, thread } = await asks(where);
          await person.stops!(thread, where);
          await ends.waits(0);
          await ends.online();
          await ends.quiet();
          expect(ends.given).toEqual([]);
          expect(person.sees(where)).not.toContain(working[where][0]);
          await only(
            ...person.sees(where).filter((line) => line.includes("won't run")),
            // Slack's person just read that it won't run.
            ...(way === SLACK ? [] : way.stopped[where]),
          );
        },
      );

      it("#5721: is over once its person asked for a new chat there", async () => {
        const { ends, only, person, thread } = await asks("own");
        const [first] = ends.world.waiting();
        await person.types("new chat", "own", { thread });
        await soon(() => expect(ends.world.waiting()[0]?.eventId).not.toBe(first!.eventId));
        await ends.waits(1);
        await ends.online();
        await only(own("New chat. What should Maple do?"));
        expect(ends.given).toEqual([]);
      });

      it.each(["unlinks it", "chooses another bot", "turns real work on"])(
        "#5721: never runs once its person %s in Clawtrate",
        async (what) => {
          const { ends, linkId, person } = await asks("own");
          await ends.passes(1_000);
          if (what === "unlinks it") await ends.engine.call("unlink", { linkId });
          else if (what === "chooses another bot")
            await ends.engine.call("bot", { linkId, was: "maple", botId: "cedar" });
          else await ends.engine.call("use", { linkId, on: true });
          await ends.online();
          await ends.waits(0);
          // With no link left there is nothing to connect for.
          if (what === "unlinks it")
            await soon(() => expect(ends.engine.links()?.links).toEqual([]));
          else await ends.quiet();
          await ends.world.host.settled();
          expect(ends.given).toEqual([]);
          expect(person.sees()).toEqual(what === "unlinks it" ? gone : changed.own);
        },
      );

      it("#5831: says in a channel how it ended once its person chose another bot in Clawtrate", async () => {
        const { ends, linkId, only } = await asks("channel");
        await ends.passes(1_000);
        await ends.engine.call("bot", { linkId, was: "maple", botId: "cedar" });
        await ends.online();
        await ends.waits(0);
        await only(...changed.channel);
        expect(ends.given).toEqual([]);
      });

      it.each(["its alarm", "its computer"])(
        "#5721: is in no store, and is said not to run after the service started again, by %s",
        async (first) => {
          const { ends, only } = await asks("own", "canary-7f3a question");
          const stored = () => {
            expect(ends.world.waiting()).toHaveLength(1);
            expect(Object.keys(ends.world.waiting()[0]!).toSorted()).toEqual(
              [
                "at",
                "eventId",
                "linkId",
                "threadId",
                ...(way === COMMAND ? ["alone"] : []),
              ].toSorted(),
            );
            expect(ends.world.host.everything()).not.toContain("canary-7f3a");
          };
          stored();
          await ends.world.restart();
          stored();
          // The address of a command is in no store either, so nothing can be said there.
          const over = way === COMMAND ? working.own : [wont.own];
          if (first === "its alarm") await ends.passes(10_000);
          await ends.online();
          await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
          // At Discord the listener wasn't back yet, and has it a minute later.
          await ends.listens();
          await ends.passes(MINUTE + 1_000);
          await only(...over);
          expect(ends.given).toEqual([]);
          expect(ends.world.lines.join()).not.toContain("canary-7f3a");
        },
      );

      it("#5721: is answered by an engine that started again meanwhile, once", async () => {
        const { ends, person, sees } = await begins();
        await ends.link(person, "own");
        const { home } = ends.engine;
        await ends.away();
        await person.types("Is the light on?");
        await ends.waits(1);
        await sees(working.own);
        await ends.start(home);
        await sees([own(ANSWER)]);
        await soon(async () => expect(await ends.engine.waiting()).toEqual([]));
        await ends.quiet();
        await ends.start(await ends.cutOff());
        await ends.quiet();
        expect(person.sees()).toEqual([own(ANSWER)]);
        expect(ends.given).toHaveLength(1);
      });

      it("#5721: doesn't run again in an engine that had it, stopped and is back", async () => {
        const { ends, person, sees } = await begins();
        ends.answer = () => LONG_RUN;
        await ends.link(person, "own");
        ends.sticks("out");
        await person.types("Is the light on?");
        await begun(ends);
        const home = await ends.cutOff();
        ends.unsticks();
        await ends.waits(1);
        await ends.start(home);
        await sees(restarted.own);
        await ends.quiet();
        await ends.passes(5 * MINUTE);
        expect(person.sees()).toEqual(restarted.own);
        expect(ends.given).toHaveLength(1);
      });

      it.each(["a yes", "Start"])(
        "#5721: is said to wait for its person when its engine had it, waits for %s and is back",
        async (what) => {
          const { ends, person, sees } = await begins();
          ends.answer = () => ASKS;
          await ends.link(person, "own");
          const late = what === "Start" ? 11 * MINUTE : 0;
          await ends.passes(late);
          await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
          ends.sticks("out");
          await person.types("Is the light on?", "own", { late });
          await soon(async () =>
            what === "Start"
              ? expect(await ends.engine.waiting()).toMatchObject([{ stands: "start" }])
              : expect((await chatOf(ends)).requests).toMatchObject([{ status: "open" }]),
          );
          await ends.waits(1);
          expect(person.sees()).toEqual(working.own);
          await ends.passes(12_000);
          expect(person.sees()).toEqual(held.own);
          await ends.blinks();
          await ends.waits(0);
          const waits = [own("Maple is waiting for you in Clawtrate. [Open Clawtrate]")];
          await sees(waits);
          await ends.passes(1_000);
          expect(person.sees()).toEqual(waits);
        },
      );

      it.each(["is back", "started again"])(
        "#5721: says once that a new chat began when its engine had that and %s",
        async (what) => {
          const { ends, person, sees } = await begins();
          await ends.link(person, "own");
          ends.sticks("out");
          await person.types("new chat");
          await ends.waits(1);
          if (what === "is back") await ends.blinks();
          else {
            const home = await ends.cutOff();
            ends.unsticks();
            await ends.start(home);
          }
          await ends.waits(0);
          const says = [own("New chat. What should Maple do?")];
          await sees(says);
          await ends.passes(5 * MINUTE);
          await ends.quiet();
          expect(person.sees()).toEqual(says);
          expect(ends.given).toEqual([]);
        },
      );

      it("#5721: is answered when its engine had it before real work was turned on there", async () => {
        const { ends, person, sees } = await begins();
        const release = ends.holds(ANSWER);
        const linkId = await ends.link(person, "own");
        ends.sticks("out");
        await person.types("Is the light on?");
        await soon(() => expect(ends.given).toHaveLength(1));
        await ends.waits(1);
        await ends.engine.call("use", { linkId, on: true });
        await ends.blinks();
        await ends.waits(0);
        expect(person.sees()).toEqual(working.own);
        release();
        await sees([own(ANSWER)]);
        await ends.quiet();
        expect(person.sees()).toEqual([own(ANSWER)]);
        expect(ends.given).toHaveLength(1);
      });

      it.each([3, 12])(
        "#5841: reads nothing after its whole answer, though its engine doesn't hear for %i minutes that it is there",
        async (minutes) => {
          const { ends, person } = await begins();
          const release = ends.holds(ANSWER);
          await ends.link(person, "own");
          await person.types("Is the light on?");
          await soon(() => expect(ends.world.host.running()).toHaveLength(1));
          await ends.world.host.settled();
          ends.sticks("in");
          release();
          await soon(() => expect(person.sees()).toContain(own(ANSWER)));
          await ends.passes(minutes * MINUTE);
          await soon(() => expect(person.sees()).toEqual([own(ANSWER)]));
          await ends.online();
          await ends.quiet();
          await ends.passes(MINUTE);
          expect(person.sees()).toEqual([own(ANSWER)]);
        },
      );

      /** Its answer gets there, its engine never hears so, and then its computer is gone. */
      const unheard = async (begun: Awaited<ReturnType<typeof begins>>, release: () => void) => {
        const { ends, person } = begun;
        ends.sticks("in");
        release();
        await soon(() => expect(person.sees()).toContain(own(ANSWER)));
        await ends.world.host.settled();
        await ends.offline();
      };

      it.each(["nothing before it", "that its computer couldn't be reached"])(
        "#5841: reads nothing beside its whole answer while its computer stays away, having read %s",
        async (before) => {
          const begun = await begins();
          const { ends, person } = begun;
          const release = ends.holds(ANSWER);
          await ends.link(person, "own");
          await person.types("Is the light on?");
          await soon(() => expect(ends.given).toHaveLength(1));
          await ends.world.host.settled();
          if (before !== "nothing before it") {
            await ends.offline();
            await ends.passes(3 * MINUTE);
            expect(person.sees()).toEqual(away.own);
            await ends.online();
            await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
            await ends.world.host.settled();
          }
          await unheard(begun, release);
          await ends.alone(3 * MINUTE);
          expect(person.sees()).toEqual([own(ANSWER)]);
          await ends.alone(25 * 60 * MINUTE);
          expect(person.sees()).toEqual([own(ANSWER)]);
        },
      );

      it("#5841: reads that the one still at work comes later when a newer one there has its whole answer", async () => {
        const begun = await begins();
        const { ends, person, sees } = begun;
        const slow = ends.holds("The slow answer.");
        await ends.link(person, "own");
        const thread = await person.types("The slow one?");
        await soon(() => expect(ends.given).toHaveLength(1));
        await person.types("new chat", "own", { thread });
        const begunAnew = own("New chat. What should Maple do?");
        await soon(() => expect(person.sees()).toContain(begunAnew));
        const release = ends.holds(ANSWER);
        await person.types("Is the light on?", "own", { thread });
        await soon(() => expect(ends.given).toHaveLength(2));
        await ends.world.host.settled();
        await unheard(begun, release);
        await ends.alone(3 * MINUTE);
        await sees([begunAnew, own(ANSWER), ...away.own]);
        await ends.online();
        slow();
        await sees([begunAnew, own(ANSWER), own("The slow answer.")]);
      });

      /** Its answer waits for Post in the channel as the line is cut, with `lost` lost on it. */
      const readied = async (lost: "both words" | "the card" | "the word of the card") => {
        const begun = await begins();
        const { ends, looks, person, sees } = begun;
        const release = ends.holds(ANSWER);
        await ends.link(person, "channel");
        const before = person.sees("channel");
        if (lost === "both words") ends.sticks("out");
        await person.types("Is the light on?", "channel");
        await soon(() => expect(ends.given).toHaveLength(1));
        if (lost === "both words") await ends.waits(1);
        else {
          await soon(() => expect(ends.world.host.running()).toHaveLength(1));
          await ends.world.host.settled();
          ends.sticks(lost === "the card" ? "out" : "in");
        }
        release();
        await soon(() => expect(ends.engine.links()?.waiting).toMatchObject([{ stands: "post" }]));
        /** The one card stands there, also later, and Post posts its answer once. */
        const once = async () => {
          await looks([...before, ...card(ANSWER)]);
          await ends.quiet();
          await ends.passes(MINUTE);
          expect(person.sees("channel").toSorted()).toEqual(
            [...before, ...card(ANSWER)].toSorted(),
          );
          await person.presses("Post", "channel");
          await sees([...before, ANSWER, POSTED], "channel");
          await ends.quiet();
          await ends.passes(MINUTE);
          expect(person.sees("channel").toSorted()).toEqual([...before, ANSWER, POSTED].toSorted());
          expect(await ends.engine.waiting()).toEqual([]);
          expect(ends.given).toHaveLength(1);
        };
        return { ...begun, before, once };
      };

      it.each(["both words", "the card"] as const)(
        "#5721: has its answer to post there when the line was cut as that got ready, with %s lost",
        async (lost) => {
          const { before, ends, once, sees } = await readied(lost);
          await sees([...before, ...working.channel], "channel");
          await ends.blinks();
          await ends.waits(0);
          await once();
        },
      );

      it("#5721: has its answer to post there once when that arrived, and the word of it was lost", async () => {
        const { ends, once, person } = await readied("the word of the card");
        const [first] = way.ready ?? card(ANSWER);
        const cards = () => person.sees("channel").filter((line) => line === first);
        await soon(() => expect(cards()).toHaveLength(1));
        await ends.blinks();
        await ends.quiet();
        expect(cards()).toHaveLength(1);
        await once();
      });

      it.each(["posted", "not posted"])(
        "#5721: has no card there when its answer was %s from Clawtrate before the line was back",
        async (what) => {
          const { before, ends, person, sees } = await readied("both words");
          await ends.offline();
          const [one] = await ends.engine.waiting();
          const { digest } = one!.reply!;
          const over =
            what === "posted"
              ? ends.engine.call("post", { seq: one!.seq, digest })
              : ends.engine.call("dismiss", { seq: one!.seq });
          await ends.online();
          await over;
          await ends.waits(0);
          const lines = [...before, ...(what === "posted" ? [ANSWER] : way.dont)];
          await sees(lines, "channel");
          await ends.quiet();
          await ends.passes(MINUTE);
          expect(person.sees("channel").toSorted()).toEqual(lines.toSorted());
          expect(await ends.engine.waiting()).toEqual([]);
        },
      );

      it.each([
        ["is gone", "own"],
        ["is gone", "channel"],
        ["says nothing", "own"],
      ] as const)(
        "#5721: leaves the line of those that wait there standing when one more can't wait, as its computer %s (%s)",
        async (how, where) => {
          const { ends, person } = await begins();
          await ends.link(person, where);
          ends.world.still();
          if (how === "is gone") await ends.offline();
          else ends.sticks("out");
          const thread = await person.types("The first?", where);
          for (let i = 1; i < 5; i += 1) await person.types("One more?", where, { thread });
          await ends.waits(5);
          await ends.passes(20_000);
          const theirs = person.sees(where);
          expect(theirs).toEqual(expect.arrayContaining(held[where]));
          await person.types("Too many?", where, { thread });
          await soon(() => expect(person.sees(where)).toContain(wont[where]));
          await ends.world.host.settled();
          expect(person.sees(where).toSorted()).toEqual(
            [...theirs, wont[where], ...heldStays[where]].toSorted(),
          );
          await ends.waits(5);
        },
      );
    });

    describe("a question whose person read that it won't run", () => {
      /** Asks `text`, and nothing the engine says of it gets through until `arrives`. */
      const asks = async (
        where: "own" | "channel",
        said: Said,
        { ahead = 0, late = 0, text = "Is the light on?" } = {},
      ) => {
        const begun = await begins();
        const { ends, looks, person, sees } = begun;
        const release = ends.holds(said);
        const linkId = await ends.link(person, where);
        if (said === ASKS) {
          await ends.engine.call("use", { linkId, on: true });
          await soon(() => expect(ends.engine.links()?.links[0]?.use).toBe("on"));
        }
        await ends.passes(late);
        ends.engine.clock.advance(ahead);
        await ends.engine.waiting();
        await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
        const before = person.sees(where);
        const arrives = ends.sticks("out");
        const thread = await person.types(text, where, { late });
        if (text !== "new chat" && late === 0) await soon(() => expect(ends.given).toHaveLength(1));
        const lines = [...before, wont[where]];
        /** It waited for its computer for two minutes. */
        const reads = async () => {
          await ends.waits(1);
          // Time that passes for the service alone leaves the engine its connection.
          await (ahead + late > 0 ? ends.alone : ends.passes)(2 * MINUTE + CHAT_GOT_MS);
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
          const first = await asks(where, LONG_RUN, { ahead: 2 * MINUTE });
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
          late: 11 * MINUTE,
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
      const CANT =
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
          await sees([...lines, ...shown, CANT], "channel");
          lines.push(CANT);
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
          const result = before.some((line) => shown.includes(line)) ? [] : [POSTED];
          await only([...before, ANSWER, ...result, ...(hands["plan.txt"] ? [way.posted] : [])]);
          await stands([]);
          expect(person.files()).toEqual(hands["plan.txt"] ? ["plan.txt"] : []);
        };
        return {
          ...begun,
          givenUp,
          goes,
          lines,
          only,
          posted,
          press,
          shown,
          stands,
          thread,
          waits,
        };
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

      it("#5427: is waited for longer than a question, and posts once with a private result", async () => {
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
            await soon(() => expect(person.sees("channel")).toContain(CANT));
            lines.push(CANT);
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
          if (how !== "away" || way !== SLACK) lines.push(...way.stopped.channel);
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
        const attempts = loseDeliveries(ends.world.host.unanswered, 2);
        await press();
        await posted();
        expect(attempts()).toBe(1);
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

      it("#5427: is over with its engine starting again after its person read that, and Post works after it where it can", async () => {
        const { ends, givenUp, goes, lines, only, press, shown, stands } = await shows();
        ends.world.pressMs = 2_000;
        ends.sticks("out");
        await press();
        await stands(["posting"]);
        await givenUp();
        const home = await ends.cutOff();
        ends.unsticks();
        await ends.start(home);
        if (outlives) return goes([...lines, ...strands(shown)]);
        await only([...lines, ...shown]);
        await stands([]);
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

  it.each(
    stops.flatMap((way) => [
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

  it.each(stops)(
    "#6396: what its person stopped is over, though its computer was gone for longer than the service knows of that ($name)",
    async ({ at, own }) => {
      const ends = await bothEnds();
      const person = at(ends);
      ends.answer = () => LONG_RUN;
      await ends.link(person, "own");
      const thread = await person.types("Is the light on?");
      await begun(ends);
      await ends.world.host.settled();
      await ends.offline();
      await person.stops!(thread);
      await soon(() => expect(person.sees()).toEqual([expect.stringContaining(WONT)]));
      const after = person.sees();
      await ends.alone(24 * 60 * MINUTE);
      expect(ends.world.host.inRooms()).not.toContain('"stop:');
      ends.engine.clock.advance(24 * 60 * MINUTE);
      await ends.online();
      await stopped(ends);
      ends.answer = () => ANSWER;
      await person.types("Is the light on now?");
      const all = [...after, own(ANSWER)].toSorted();
      await soon(() => expect(person.sees().toSorted()).toEqual(all));
      await ends.quiet();
      expect(person.sees().toSorted()).toEqual(all);
    },
    40_000,
  );

  it.each(stops)(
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

  describe.each(stops)("$name", ({ at, stopped, working }) => {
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
        const after = [...(where === "own" ? [] : before), ...stopped[where]];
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
      await soon(() => expect(person.sees()).toEqual(stopped.own));
      release();
      await person.types("Is the light on?", "own", { thread });
      await soon(() => expect(person.sees()).toEqual([...stopped.own, ANSWER]));
      expect(ends.given).toHaveLength(1);
      expect(ends.given[0]).toContain("Is the light on?");
    });
  });
}
