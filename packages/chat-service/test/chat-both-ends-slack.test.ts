// Slack, from what a person types to what they see: `chat-both-ends.ts`.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { soon } from "../../engine/test/chat-service-stand-in.ts";
import { Awake } from "../src/day.ts";
import { EngineRoom } from "../src/engine-room.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { LINES } from "../src/words.ts";
import { ANSWER, MINUTE, POSTED, SLACK, talks } from "./chat-both-ends.ts";
import { atSlack, bothEnds, chosen, type Ends } from "./chat-ends.ts";
import { BOT } from "./stand-ins.ts";
import { ANA } from "./world.ts";

talks(SLACK);

/** Slack tells that this direct message was deleted, and only then brings it. Gives what brought it. */
async function deletedFirst({ world }: Ends, text: string, more: object = {}) {
  const ts = (world.now() / 1000).toFixed(6);
  const message = world.direct(text, { ts, ...more });
  const { channel } = message;
  await world.post(
    world.event({
      ...{ type: "message", subtype: "message_deleted", channel_type: "im", channel },
      ...{ deleted_ts: ts, previous_message: message },
    }),
  );
  await world.host.settled();
  const late = world.event(message);
  await world.post(late);
  await world.host.settled();
  return late;
}

it("#5896: Slack can report a deleted direct message before the message itself, also the first one", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  await ends.link(person, "own");
  await deletedFirst(ends, "Is it raining?");
  await ends.quiet();
  expect(ends.given).toEqual([]);
  expect(person.sees()).toEqual([]);
  await person.types("Is the light on?");
  await soon(() => expect(person.sees()).toEqual([ANSWER]));
  await ends.quiet();
  await deletedFirst(ends, "Which one?");
  await ends.quiet();
  expect(ends.given).toHaveLength(1);
  expect(person.sees()).toEqual([ANSWER]);
  expect(ends.world.waiting()).toEqual([]);
});

it("#5896: a deleted reply leaves the line of a question that waits in its thread", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  await ends.link(person, "own");
  await ends.offline();
  const thread_ts = await person.types("Is the light on?");
  await ends.waits(1);
  await ends.passes(11_000);
  const waits = person.sees();
  expect(waits).toHaveLength(1);
  await deletedFirst(ends, "Which one?", { thread_ts });
  expect(person.sees()).toEqual(waits);
  await ends.online();
  await soon(() => expect(person.sees()).toEqual([ANSWER]));
  await ends.quiet();
  expect(ends.given).toHaveLength(1);
});

/** The word of a new chat comes back late from the engine's room, as over a slow network. */
function slowNewChat() {
  let slowed = 0;
  const { deliver } = EngineRoom.prototype;
  const spy = vi.spyOn(EngineRoom.prototype, "deliver").mockImplementation(async function (
    this: EngineRoom,
    delivery,
  ) {
    const said = await deliver.call(this, delivery);
    if (!("text" in delivery) || !delivery.text.includes("new chat")) return said;
    // Longer than the sign waits for it.
    await new Promise((resolve) => setTimeout(resolve, 400));
    slowed += 1;
    return said;
  });
  onTestFinished(() => spy.mockRestore());
  return () => slowed;
}

describe.each(["at once", "late"])("a new chat beside a waiting question, answered %s", (when) => {
  /** A question that waits for its computer, with the line that says so. */
  async function waiting() {
    const ends = await bothEnds();
    const person = atSlack(ends);
    await ends.link(person, "own");
    await ends.offline();
    const thread = await person.types("Is the light on?");
    await ends.waits(1);
    await ends.passes(11_000);
    const waits = person.sees();
    expect(waits).toEqual([LINES.held("Maple")]);
    return { ends, person, thread, waits, slowed: when === "late" ? slowNewChat() : () => 1 };
  }

  it.each(["Slack's own sign", "a line of the service's own"])(
    "#6548: deleted before it came, it leaves the question's line, beside %s",
    async (sign) => {
      const { ends, person, thread, waits, slowed } = await waiting();
      if (sign !== "Slack's own sign")
        ends.world.slack.next("agents.sessions.setStatus", {
          answer: { ok: false, error: "feature_disabled" },
        });
      await deletedFirst(ends, "new chat", { thread_ts: thread });
      expect(slowed()).toBe(1);
      expect(person.sees()).toEqual(waits);
      expect(ends.world.waiting()).toHaveLength(1);
      await ends.online();
      await soon(() => expect(person.sees()).toEqual([ANSWER]));
      await ends.quiet();
      expect(person.sees()).toEqual([ANSWER]);
      expect(ends.given).toHaveLength(1);
    },
  );

  it("#6548: deleted before it came, it does nothing when Slack brings it again after a restart", async () => {
    const { ends, person, thread, waits } = await waiting();
    const late = await deletedFirst(ends, "new chat", { thread_ts: thread });
    expect(person.sees()).toEqual(waits);
    await ends.world.restart();
    await ends.world.post(late);
    await ends.world.host.settled();
    expect(person.sees()).toEqual(waits);
    // A question's words are never written down, so one that waited over a restart won't run.
    await ends.online();
    await soon(() => expect(person.sees()).toEqual([LINES.unreachable("Maple")]));
    await ends.quiet();
    expect(person.sees()).toEqual([LINES.unreachable("Maple")]);
    expect(ends.given).toEqual([]);
  });

  it("#6548: not deleted, it takes the question's place and its line away", async () => {
    const { ends, person, thread, waits, slowed } = await waiting();
    const [first] = ends.world.waiting();
    await person.types("new chat", "own", { thread });
    await ends.world.host.settled();
    expect(slowed()).toBe(1);
    expect(person.sees()).not.toEqual(expect.arrayContaining(waits));
    expect(ends.world.waiting().map(({ eventId }) => eventId)).not.toContain(first!.eventId);
    await ends.online();
    await soon(() => expect(person.sees()).toEqual(["New chat. What should Maple do?"]));
    await ends.quiet();
    expect(ends.given).toEqual([]);
  });
});

it.each(["alone", "after a question that still shows as at work"])(
  "#6965: a new chat its computer is slow to take keeps saying that the bot works until it says that it waits, %s",
  async (what) => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    await ends.link(person, "own");
    await ends.offline();
    const own = LINES.working("Maple");
    const refused = { answer: { ok: false, error: "feature_disabled" } };
    ends.world.slack.next("agents.sessions.setStatus", refused, refused);
    let more = {};
    if (what !== "alone") {
      more = { thread: await person.types("Is the light on?") };
      await ends.waits(1);
      expect(person.sees()).toEqual([own]);
    }
    const slowed = slowNewChat();
    await person.types("new chat", "own", more);
    await ends.world.host.settled();
    expect(slowed()).toBe(1);
    // The earlier question's line is gone, and this one is the new chat's.
    const lines = ends.world.slack.of("chat.postMessage").filter(({ body }) => body.text === own);
    const taken = ends.world.slack.of("chat.delete").map(({ body }) => body.ts);
    expect(person.sees()).toEqual([own]);
    expect(taken).toEqual(lines.slice(0, -1).map(({ answer }) => answer!.ts));
    await ends.passes(11_000);
    expect(person.sees()).toEqual([LINES.held("Maple")]);
    await ends.online();
    await soon(() => expect(person.sees()).toEqual(["New chat. What should Maple do?"]));
    await ends.quiet();
    expect(person.sees()).toEqual(["New chat. What should Maple do?"]);
    expect(ends.given).toEqual([]);
  },
);

it("#5896: a late new chat at Slack starts the chat before the later question runs", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  await ends.link(person, "own");
  ends.world.still();
  await ends.offline();
  await ends.passes(5_000);
  const thread = await person.types("Is the light on?");
  await ends.waits(1);
  await person.types("new chat", "own", { thread, late: 2_000 });
  await ends.waits(2);
  await ends.online();
  await soon(() => expect(person.sees()).toEqual(["New chat. What should Maple do?", ANSWER]));
  await ends.quiet();
  expect(ends.given).toHaveLength(1);
});

it("#9164: in Slack the next message goes on with the chat, and says so when that was deleted", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  await ends.link(person, "own");
  await person.types("Is the light on?");
  await soon(() => expect(person.sees()).toEqual([ANSWER]));
  ends.answer = () => "The blue one.";
  await person.types("Which one?");
  await soon(() => expect(person.sees()).toEqual([ANSWER, "The blue one."]));
  await ends.quiet();
  const first = ["person: Is the light on?", `bot: ${ANSWER}`];
  const [chat] = await ends.chats();
  expect(chat).toEqual([...first, "person: Which one?", "bot: The blue one."]);

  await ends.engine.ask("command", "task.delete", { taskId: ends.engine.tasks()[0]!.id });
  await person.types("And the red one?");
  const line = "Your last chat was deleted in Clawtrate, so this is a new one.";
  await soon(() => expect(person.sees()).toEqual([ANSWER, "The blue one.", line, "The blue one."]));
  expect(await ends.chats()).toEqual([["person: And the red one?", "bot: The blue one."]]);
});

describe("another bot is chosen for a linked channel", () => {
  /** Maple answers in a channel, and its person is about to give that to Cedar. */
  const moving = async () => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const direct = await ends.link(person, "own");
    const linkId = await ends.link(person, "channel");
    const { request } = await ends.engine.call<{ request: string }>("channel", { linkId: direct });
    await person.chooses("channel");
    const place = await chosen(ends, request, "C0GENERAL");
    const confirm = { ...place, botId: "cedar", replaces: linkId, was: "maple" };
    /** The next question there runs once, and this bot is the one that has it. */
    const answers = async (botId: string) => {
      const before = new Set(ends.engine.tasks().map(({ id }) => id));
      const given = ends.given.length;
      await person.types("Is the light on?", "channel");
      await soon(() => expect(person.sees("channel").at(-1)).toContain(ANSWER));
      await ends.quiet();
      expect(ends.given).toHaveLength(given + 1);
      const added = ends.engine.tasks().filter(({ id }) => !before.has(id));
      expect(added).toMatchObject([{ botId }]);
      expect(ends.engine.links()?.links).toMatchObject([
        { direct: true, botId: "maple", trouble: null },
        { id: linkId, botId, trouble: null },
      ]);
    };
    return { answers, confirm, ends, linkId, person };
  };

  it("#6414: the first bot goes on when the service has said yes and the engine never hears it", async () => {
    const { answers, confirm, ends } = await moving();
    ends.world.host.unanswered.add("link");
    await expect(ends.engine.call("confirm", confirm)).rejects.toThrow("Nothing was");
    ends.world.host.unanswered.delete("link");
    // Whatever would be ended there after a while is ended by then.
    await ends.passes(2 * MINUTE);
    await ends.quiet();
    await answers("maple");
  });

  it.each(["before", "after"])(
    "#6414: exactly one bot answers when the engine starts again just %s it had the move",
    async (when) => {
      const { answers, confirm, ends, linkId } = await moving();
      const link = InstallationRoom.prototype.link;
      const { promise, resolve } = Promise.withResolvers<void>();
      const held = vi.spyOn(InstallationRoom.prototype, "link").mockImplementation(async function (
        this: InstallationRoom,
        given,
      ) {
        const linked = await link.call(this, given);
        if (when === "before") await promise;
        return linked;
      });
      onTestFinished(() => {
        resolve();
        held.mockRestore();
      });
      const made = ends.engine.call("confirm", confirm);
      void made.catch(() => {});
      await soon(() => expect(held).toHaveBeenCalledOnce());
      if (when === "after") await made;
      const home = await ends.cutOff();
      resolve();
      await ends.start(home);
      await ends.quiet();
      expect(ends.engine.links()?.linking).toBeNull();
      expect((await ends.world.host.everything()).includes(linkId)).toBe(true);
      await answers(when === "before" ? "maple" : "cedar");
    },
  );

  it("#6414: a bot answers on where another computer has the conversation, until the person says yes there", async () => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const linkId = await ends.link(person, "own");
    const other = await ends.world.engine();
    const { finished, request } = await ends.world.signIn(other);
    const { placeId } = finished.places[0]!.place;
    const face = { name: "Pip", picture: null };
    const link = { kind: "link", linkId: "link-other", request, placeId, face };
    expect(await other.call(link)).toMatchObject({ ok: false, why: "elsewhere" });
    await ends.quiet();
    await person.types("Is the light on?");
    await soon(() => expect(person.sees()).toEqual([ANSWER]));
    expect(ends.engine.links()?.links).toMatchObject([{ id: linkId, trouble: null }]);

    expect(await other.call({ ...link, instead: true })).toMatchObject({ ok: true });
    await soon(() =>
      expect(ends.engine.links()?.links).toMatchObject([{ id: linkId, trouble: "moved" }]),
    );
    await person.types("And now?");
    expect(await other.seen("event")).toMatchObject({ text: "And now?" });
    expect(ends.given).toHaveLength(1);
  });

  it.each(["between the service's rooms", "on its way to the engine"])(
    "#6414: a yes to that whose answer is lost %s leaves no link on either side, until the person links it again",
    async (where) => {
      const ends = await bothEnds();
      const person = atSlack(ends);
      const other = await ends.world.engine();
      await ends.world.link(other);
      const place = await person.allows("own");
      const confirm = { ...place, botId: "maple", replaces: null, was: null };
      expect(await ends.engine.call("confirm", confirm)).toBeNull();
      await soon(() => expect(ends.engine.links()?.linking).toMatchObject({ elsewhere: true }));

      const inside = where.startsWith("between");
      if (inside) ends.world.host.unanswered.add("link");
      else ends.sticks("in");
      const made = ends.engine.call("confirm", { ...confirm, instead: true });
      void made.catch(() => {});
      // The service has it: the bot on the other computer has stopped.
      const removed = await other.seen("event", (one) => one.kind === "removed");
      expect(removed).toMatchObject({ linkId: "link-1", why: "moved" });
      if (!inside) {
        await soon(() => expect(ends.stuck()).toContain('"ok":true'));
        // The line is cut. The engine comes back only to end this, so nobody waits to see it there.
        await ends.online();
      }
      await expect(made).rejects.toThrow("Nothing was");
      // Never that nothing changed.
      await soon(() =>
        expect(ends.engine.links()?.linking).toMatchObject({ step: "ended", why: "unsure" }),
      );
      ends.world.host.unanswered.delete("link");
      await ends.passes(2 * MINUTE);
      await soon(() => expect(ends.engine.links()?.links).toEqual([]));
      await ends.world.host.settled();
      expect(ends.world.host.everything()).not.toMatch(/"(link|ending):/);
      // Its hello had gone out. Slack says that it is over too, once.
      await ends.world.greeted("Maple");
      const over = "No bot is linked here anymore. [Open Clawtrate]";
      expect(person.sees()).toEqual([over]);
      await person.types("Is the light on?");
      expect(ends.given).toEqual([]);
      expect(other.deliveries.filter((one) => "text" in one)).toEqual([]);

      await ends.link(person, "own");
      await person.types("And now?");
      await soon(() => expect(person.sees()).toEqual([over, ANSWER]));
      expect(ends.given).toHaveLength(1);
    },
  );
});

describe("another channel is being linked", () => {
  /** Their own messages and a channel are linked, and Link a channel was pressed since. */
  const asking = async () => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const linkId = await ends.link(person, "own");
    await ends.link(person, "channel");
    const { request } = await ends.engine.call<{ request: string }>("channel", { linkId });
    return { ends, person, request };
  };
  const answered = async (ends: Ends, person: ReturnType<typeof atSlack>) => {
    const told = () => person.sees("channel").filter((line) => line.includes("finish linking"));
    // As that channel was linked.
    const before = told();
    await person.types("Is the light on?", "channel");
    await soon(() => expect(ends.given).toHaveLength(1));
    await soon(() => expect(person.sees("channel").join("\n")).toContain(ANSWER));
    expect(told()).toEqual(before);
  };

  it("#6401: a question in a linked channel goes to its bot once the engine started again", async () => {
    const { ends, person } = await asking();
    await ends.start(await ends.cutOff());
    await ends.quiet();
    expect(ends.engine.links()?.linking).toBeNull();
    await answered(ends, person);
  });

  it("#6401: so it does when only a later sign-in could let go of that linking", async () => {
    const { ends, person } = await asking();
    const home = await ends.cutOff();
    ends.world.host.lost.add("release");
    await ends.start(home);
    await ends.quiet();
    expect(ends.world.host.everything()).toContain("hold:");
    ends.world.host.lost.delete("release");
    await ends.blinks();
    await ends.quiet();
    await answered(ends, person);
  });

  it("#6401: that goes on over a line that was only cut, before and after the channel was chosen", async () => {
    const { ends, person, request } = await asking();
    await ends.blinks();
    await ends.quiet();
    await person.chooses("other");
    const { placeId } = await chosen(ends, request, "C0OTHER");
    await ends.blinks();
    await ends.quiet();
    await ends.engine.call("confirm", { request, placeId, botId: "maple", replaces: null });
    await soon(() => expect(ends.engine.links()?.links).toHaveLength(3));
    expect(ends.given).toEqual([]);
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

it("#5895: the bot gets the first person's mention in a direct message, a channel and Ask", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  const { world } = ends;
  await ends.link(person, "own");
  await ends.link(person, "channel");
  const direct = "<@U0SAM> is on call. Who's on call?";
  const channel = "<@U0SAM> new chat";
  const quoted = `<@${BOT}> <@U0SAM> is on call.`;
  await person.types(direct);
  await soon(() => expect(person.sees()).toEqual([ANSWER]));
  await person.types(channel, "channel");
  await soon(() => expect(person.sees("channel").join()).toContain("[Post]"));
  await world.post(
    world.slackAction({
      type: "message_action",
      callback_id: "ask",
      trigger_id: "trigger-1",
      response_url: "https://hooks.slack.com/actions/T0/1/abc",
      channel: { id: "C0GENERAL" },
      message: { user: "U0OTHER", text: quoted, ts: world.stamp() },
    }),
  );
  await soon(() => expect(world.slack.of("respond").at(-1)?.body.text).toBe(ANSWER));
  await ends.quiet();
  const questions = (await ends.chats()).map(([first]) => first);
  expect(questions).toEqual(
    expect.arrayContaining([
      `person: ${direct}`,
      `person: ${channel}`,
      `person: [Someone else wrote this in Slack, and the person asks about it.]\n\n${quoted}`,
    ]),
  );
  for (const [index, text] of [direct, channel, quoted].entries())
    expect(ends.given[index]).toContain(text);
});

it("#5895: mentioning only the app gives private help and a file alone starts a run", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  await ends.link(person, "own");
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const prompt = "Write your question after @Clawtrate.";
  await person.types(`<@${BOT}>`);
  await person.types("", "channel");
  await ends.quiet();
  expect(person.sees()).toEqual([prompt]);
  expect(person.sees("channel")).toEqual([...before, `(only you) ${prompt}`]);
  expect(await ends.chats()).toEqual([]);
  expect(ends.given).toEqual([]);
  expect(await ends.engine.waiting()).toEqual([]);
  await person.types("", "own", { file: { name: "notes.txt", size: 5 } });
  await soon(() => expect(person.sees()).toEqual([prompt, ANSWER]));
  expect(ends.given).toHaveLength(1);
  expect(ends.given[0]).toContain("notes.txt");
});

it("#9162: 'Stopped.' comes once for what a Stop ended, and never while the answer still arrives", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  const { slack } = ends.world;
  ends.answer = () => [{ type: "pause", ms: 60_000 }];
  await ends.link(person, "own");
  const first = await person.types("Is the light on?");
  await soon(() => expect(ends.given).toHaveLength(1));
  await person.stops!(first);
  await soon(() => expect(person.sees()).toEqual(["Stopped."]));
  await person.stops!(first);
  await ends.quiet();
  expect(person.sees()).toEqual(["Stopped."]);

  ends.answer = () => "A".repeat(4_000);
  const posts = () => slack.of("chat.postMessage").filter(({ body }) => body.thread_ts === second);
  const begins = ends.holds("A".repeat(4_000));
  const second = await person.types("And the door?");
  const release = slack.hold(second);
  onTestFinished(release);
  begins();
  await soon(() => expect(posts()).toHaveLength(1));
  await person.stops!(second);
  release();
  await soon(() => expect(posts()).toHaveLength(2));
  await ends.quiet();
  expect(
    posts()
      .map(({ body }) => String(body.text))
      .join(""),
  ).toBe("A".repeat(4_000));
});

it("#5895: Stop removes the working message when Slack declines its own status", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  ends.answer = () => [
    { type: "pause", ms: 60_000 },
    { type: "say", pieces: [ANSWER] },
  ];
  await ends.link(person, "own");
  ends.world.slack.next("agents.sessions.setStatus", {
    answer: { ok: false, error: "feature_disabled" },
  });
  const thread = await person.types("Is the light on?");
  await soon(() => expect(person.sees()).toEqual(["Maple is working on it."]));
  await soon(() => expect(ends.given).toHaveLength(1));
  await person.stops!(thread);
  await soon(() => expect(person.sees()).toEqual(["Stopped."]));
  await ends.quiet();
  expect(ends.world.slack.of("chat.delete")).toHaveLength(1);
});

it.each(["kept", "ended", "sent again"] as const)(
  "#5895: Slack gets the whole-answer notice only on a live link that still lacks the answer (%s)",
  async (then) => {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const { slack } = ends.world;
    const linkId = await ends.link(person, "own");
    const first = "A".repeat(2_000);
    const second = "B".repeat(2_000);
    ends.answer = () => `${first}\n\n${second}`;
    const busy = { status: 429, headers: { "retry-after": "15" } };
    slack.next(
      "chat.postMessage",
      { answer: { ok: true, channel: "D0ANA", ts: "1800000001.000100" } },
      busy,
      busy,
    );
    // The service clock advances independently of the timer that keeps its room awake.
    const timer = vi.spyOn(Awake.prototype, "after").mockImplementation(() => () => {});
    onTestFinished(() => timer.mockRestore());
    await person.types("Say it all.");
    await soon(() => expect(slack.refused).toEqual(["chat.postMessage", "chat.postMessage"]));
    await ends.quiet();
    expect(person.sees()).toEqual([first]);
    await ends.passes(10_000);
    expect(person.sees()).toEqual([first]);
    const notice = "Maple's whole answer is in Clawtrate.";
    if (then === "ended") {
      await ends.engine.call("unlink", { linkId });
      await soon(() => expect(slack.of("auth.revoke")).toHaveLength(1));
    }
    if (then === "sent again") await ends.engine.call("again", { seq: 1 });
    await ends.passes(6_000);
    expect(timer).toHaveBeenCalledWith(15_000, expect.any(Function));
    timer.mock.calls.find(([ms]) => ms === 15_000)![1]();
    await ends.world.host.settled();
    await ends.passes(MINUTE);
    const posts = slack.of("chat.postMessage").map(({ body }) => body.text);
    const gone = "No bot is linked here anymore.";
    expect(posts).toEqual([first, { kept: notice, ended: gone, "sent again": second }[then]]);
    expect(timer.mock.calls.filter(([ms]) => ms === 15_000)).toHaveLength(1);
  },
);

describe("Post on a private Slack card", () => {
  const posted = "Posted in this channel.";
  const unsure = "Slack didn't confirm it. Look in this channel before you post it yourself.";

  async function asked(answer = ANSWER) {
    const ends = await bothEnds();
    const person = atSlack(ends);
    const linkId = await ends.link(person, "channel");
    ends.answer = () => answer;
    const thread = await person.types("Is the light on?", "channel");
    await soon(() => expect(person.sees("channel").join()).toContain("[Post]"));
    await ends.quiet();
    const { slack } = ends.world;
    const posts = () => slack.of("chat.postMessage");
    const result = async (text: string) => {
      await soon(() =>
        expect(slack.of("respond").at(-1)?.body).toMatchObject({
          response_type: "ephemeral",
          replace_original: true,
          attachments: [],
          text,
        }),
      );
      await ends.quiet();
      expect(person.sees("channel")).toContain(`(only you) ${text}`);
      expect(person.sees("channel").join()).not.toContain("[Post]");
    };
    return { ends, linkId, person, posts, result, slack, thread };
  }

  it("#6459: only the linked person sees the result, and pressing twice posts once in the original thread", async () => {
    const { ends, person, posts, result, slack, thread } = await asked();
    const [wait] = await ends.engine.waiting();
    const value = `${wait!.linkId} ${wait!.reply!.digest} ${thread}`;
    await ends.world.post(
      ends.world.slackAction(
        {
          type: "block_actions",
          channel: { id: "C0GENERAL" },
          response_url: "https://hooks.slack.com/actions/T0/1/other",
          actions: [{ action_id: "post", value, action_ts: ends.world.stamp() }],
        },
        "U0OTHER",
      ),
    );
    await ends.quiet();
    expect(slack.of("respond")).toEqual([]);
    expect(posts()).toEqual([]);
    const release = slack.hold(thread);
    onTestFinished(release);
    await person.presses("Post", "channel");
    await soon(() => expect(posts()).toHaveLength(1));
    expect(slack.of("respond")).toEqual([]);
    await person.presses("Post", "channel");
    release();
    await result(posted);
    expect(posts().map(({ body }) => body)).toMatchObject([
      { channel: "C0GENERAL", thread_ts: thread, text: ANSWER },
    ]);
    expect(slack.of("respond")).toHaveLength(1);
    expect(slack.of("respond")[0]!.address).not.toMatch(/other$/);
  });

  it("#6459: a second press while Slack takes the result leaves that result in place", async () => {
    const { person, posts, result, slack } = await asked();
    const release = slack.hold("respond");
    onTestFinished(release);
    await person.presses("Post", "channel");
    await soon(() => expect(slack.of("respond")).toHaveLength(1));
    await person.presses("Post", "channel");
    release();
    await result(posted);
    expect(slack.of("respond")).toHaveLength(1);
    expect(posts()).toHaveLength(1);
  });

  it.each([
    [
      "refused",
      { answer: { ok: false, error: "missing_scope" } },
      "Not posted. Clawtrate is missing a permission in Slack.",
    ],
    ["unconfirmed", { drop: true }, unsure],
  ] as const)(
    "#6459: the %s reply says what happened privately and never goes again on reconnect",
    async (_, turn, text) => {
      const { ends, person, posts, result, slack } = await asked();
      slack.next("chat.postMessage", turn);
      await person.presses("Post", "channel");
      await result(text);
      await ends.blinks();
      await ends.quiet();
      expect(posts()).toHaveLength(1);
      expect(ends.world.host.inRooms()).not.toContain(ANSWER);
      expect(ends.world.lines.join()).not.toContain(ANSWER);
    },
  );

  it("#6459: Slack can refuse the post and end the last link in the same answer", async () => {
    const { ends, person, posts, slack } = await asked();
    // The engine writes the result to the socket before hanging up. Seeing the link end on
    // the engine doesn't mean the service has read that last frame. Its close comes after it.
    const left = Promise.withResolvers<void>();
    const { closed } = EngineRoom.prototype;
    const spy = vi.spyOn(EngineRoom.prototype, "closed").mockImplementationOnce(function (
      this: EngineRoom,
      socket,
      goneFor,
    ) {
      closed.call(this, socket, goneFor);
      left.resolve();
    });
    onTestFinished(() => spy.mockRestore());
    slack.next("chat.postMessage", { answer: { ok: false, error: "channel_is_archived" } });
    await person.presses("Post", "channel");
    await soon(() => expect(ends.engine.links()?.links).toMatchObject([{ trouble: "place-gone" }]));
    await left.promise;
    await ends.world.host.settled();
    expect(ends.world.host.lines()).toBe(0);
    const text = "Not posted. This channel is gone in Slack.";
    expect(slack.of("respond").map(({ body }) => body)).toMatchObject([
      { response_type: "ephemeral", replace_original: true, attachments: [], text },
    ]);
    expect(person.sees("channel")).toContain(`(only you) ${text}`);
    expect(person.sees("channel").join()).not.toContain("[Post]");
    expect(posts()).toHaveLength(1);
  });

  it("#6459: an unconfirmed first part outweighs the parts that never went", async () => {
    const { person, posts, result, slack } = await asked("A".repeat(4_000));
    slack.next("chat.postMessage", { drop: true });
    await person.presses("Post", "channel");
    await result(unsure);
    expect(posts()).toHaveLength(1);
  });

  it("#6459: a refused second part says only part was posted", async () => {
    const { person, posts, result, slack } = await asked("A".repeat(4_000));
    slack.next(
      "chat.postMessage",
      { answer: { ok: true, channel: "C0GENERAL", ts: "1800000001.000100" } },
      { answer: { ok: false, error: "refused" } },
    );
    await person.presses("Post", "channel");
    await result(
      "Only part of this was posted in this channel. Slack refused it. Look there before you post the rest.",
    );
    expect(posts()).toHaveLength(2);
  });

  it("#6459: the result lost on the way to the service replaces the buttons once even if its confirmation is lost too", async () => {
    const { ends, person, posts, result, slack, thread } = await asked();
    const release = slack.hold(thread);
    onTestFinished(release);
    await person.presses("Post", "channel");
    await soon(() => expect(posts()).toHaveLength(1));
    ends.sticks("out");
    release();
    await soon(() => expect(ends.engine.links()?.waiting).toEqual([]));
    expect(person.sees("channel").join()).toContain("[Post]");
    const confirm = slack.hold("respond");
    onTestFinished(confirm);
    await ends.blinks();
    await soon(() => expect(slack.of("respond")).toHaveLength(1));
    ends.sticks("in");
    confirm();
    await result(posted);
    await ends.blinks();
    await ends.quiet();
    expect(person.sees("channel").filter((line) => line.includes(posted))).toHaveLength(1);
    expect(slack.of("respond")).toHaveLength(1);
    expect(posts()).toHaveLength(1);
  });

  it("#6459: an engine restart during the post leaves a private warning even if Slack later accepts it", async () => {
    const { ends, person, posts, result, slack, thread } = await asked();
    const release = slack.hold(thread);
    onTestFinished(release);
    await person.presses("Post", "channel");
    await soon(() => expect(posts()).toHaveLength(1));
    const home = await ends.cutOff();
    release();
    await ends.start(home);
    await result(unsure);
    expect(posts()).toHaveLength(1);
  });

  it("#6459: after the service restarts the result goes only to the linked account and the stale card cannot post after unlinking", async () => {
    const { ends, linkId, person, posts, slack, thread } = await asked();
    const release = slack.hold(thread);
    onTestFinished(release);
    await person.presses("Post", "channel");
    await soon(() => expect(posts()).toHaveLength(1));
    ends.sticks("in");
    release();
    await ends.world.host.settled();
    await ends.world.restart();
    await soon(() => expect(ends.engine.links()?.reachable).toBe(false));
    await ends.online();
    await soon(() =>
      expect(slack.of("chat.postEphemeral").at(-1)?.body).toMatchObject({
        channel: "C0GENERAL",
        thread_ts: thread,
        user: ANA,
        text: posted,
      }),
    );
    await ends.engine.call("unlink", { linkId });
    await soon(() => expect(slack.of("auth.revoke")).toHaveLength(1));
    await person.presses("Post", "channel");
    await ends.world.host.settled();
    expect(slack.of("respond").at(-1)?.body).toMatchObject({
      response_type: "ephemeral",
      text: LINES.cardEnded(),
    });
    expect(posts()).toHaveLength(1);
  });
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
      expect(before).toEqual([
        "(only you) Go back to Clawtrate to finish linking this channel. [Open Clawtrate]",
      ]);
      await person.types("Is the light on?", "channel");
      const card = `(only you) ${ANSWER} [Only you can see this.] [Post] [Don't post]`;
      await soon(() => expect(person.sees("channel")).toEqual([...before, card]));
      await person.presses("Post", "channel");
      await soon(() => expect(person.sees("channel")).toEqual([...before, POSTED, ANSWER]));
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
      const said = [
        "(only you) Go back to Clawtrate to finish linking this channel. [Open Clawtrate]",
      ];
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
        "(only you) No bot of yours is linked here. [Open Clawtrate]",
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
    const notTheirs = "(only you) No bot of yours is linked here. [Open Clawtrate]";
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

it("#6381: a question that waited doesn't begin once the app was removed, though the engine's room missed that", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  const { world } = ends;
  await ends.link(person, "own");
  await ends.offline();
  await person.types("Is the light on?");
  await ends.waits(1);
  world.host.lost.add("ended");
  await world.post(world.event({ type: "app_uninstalled" }));
  await world.host.settled();
  world.host.lost.clear();
  await ends.waits(1);
  await ends.online();
  await soon(() => expect(ends.engine.links()?.links).toMatchObject([{ trouble: "app-removed" }]));
  await ends.waits(0);
  expect(ends.given).toEqual([]);
  expect(await ends.chats()).toEqual([]);
});

it("#5897: an Ask that fails while the line is cut says so once at its own address", async () => {
  const ends = await bothEnds();
  const person = atSlack(ends);
  const { world } = ends;
  await ends.link(person, "own");
  const release = ends.holds([
    { type: "end", outcome: "failed", failure: { kind: "not_signed_in", message: "signed out" } },
  ]);
  await world.post(
    world.slackAction({
      type: "message_action",
      callback_id: "ask",
      trigger_id: "trigger-1",
      response_url: "https://hooks.slack.com/actions/T0/1/abc",
      channel: { id: "C0GENERAL" },
      message: { user: "U0OTHER", text: "Is the light on?", ts: world.stamp() },
    }),
  );
  await soon(() => expect(ends.given).toHaveLength(1));
  await world.host.settled();
  await ends.offline();
  release();
  await soon(async () => {
    const [task] = ends.engine.tasks();
    expect((await ends.engine.snapshot(task!.id)).turns).toMatchObject([{ status: "failed" }]);
  });
  await world.restart();
  await ends.online();
  const said = () =>
    world.slack.of("respond").filter(({ body }) => body.text === SLACK.failed.own[0]);
  await soon(() => expect(said()).toHaveLength(1));
  await ends.quiet();
  expect(said()).toHaveLength(1);
});
