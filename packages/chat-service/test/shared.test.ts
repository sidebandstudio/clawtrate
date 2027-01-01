import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDelivery, ChatStarted } from "@clawtrate/core";
import { EVENTS_A_DAY } from "../src/installation-room.ts";
import { MINUTE } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import { BOT, engineKey, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, FACE, TEAM, type World } from "./world.ts";

let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(() => world.close());

const inChannel = async (engine: StandInEngine) => {
  const { request } = await world.signIn(engine);
  await world.post(world.event(world.mention("here")));
  await engine.seen("place");
  const link = { kind: "link", linkId: "link-1", request, placeId: "C0GENERAL", face: FACE };
  expect(await engine.call(link)).toMatchObject({ ok: true });
  await world.host.settled();
  world.slack.calls.length = 0;
};
const sender =
  (engine: StandInEngine, linkId = "link-1") =>
  (threadId: string, what: object, sendId = world.sendId()) =>
    engine.call({ kind: "send", sendId, linkId, threadId, at: world.now(), what });
const press = (value: string, action: string, more: object = {}, user = ANA) =>
  world.slackAction(
    {
      type: "block_actions",
      channel: { id: "C0GENERAL" },
      response_url: "https://hooks.slack.com/actions/T0/2/press",
      actions: [{ action_id: action, value, action_ts: world.stamp() }],
      ...more,
    },
    user,
  );

describe("a shared channel", () => {
  it("#4187: the person sees a card first, in the channel while its thread has no reply", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    const mention = world.mention("what now?");
    await world.post(world.event(mention));
    await engine.seen("event");
    const send = sender(engine);
    await send(mention.ts, {
      as: "card",
      card: "card-1",
      text: "the answer",
      note: "Read #general.",
    });
    const [first] = world.slack.of("chat.postEphemeral");
    expect(first!.body).toMatchObject({ channel: "C0GENERAL", user: ANA, text: "the answer" });
    expect(first!.body).not.toHaveProperty("thread_ts");
    expect(JSON.stringify(first!.body.attachments)).toContain(
      `"value":"link-1 card-1 ${mention.ts}"`,
    );
    await send(mention.ts, { as: "post", text: "the answer" });
    await send(mention.ts, { as: "card", card: "card-2", text: "more" });
    expect(world.slack.of("chat.postEphemeral").at(-1)!.body.thread_ts).toBe(mention.ts);
  });

  it("#9165: a press in the channel tells the engine what the channel is called", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    const channel = { id: "C0GENERAL", name: "general" };
    await world.post(press("link-1 card-1", "post", { channel }));
    expect(await engine.seen("event", ({ kind }) => kind === "press")).toMatchObject({
      ...{ press: "post", placeName: "#general" },
    });
    await world.post(
      press("link-1 card-2", "dont", { channel: { ...channel, name: "privategroup" } }),
    );
    const second = await engine.seen("event", (one) => "card" in one && one.card === "card-2");
    expect(second).not.toHaveProperty("placeName");
  });

  it("#4187: a card shows an answer's formatting just as its post does", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    const mention = world.mention("when is it open?");
    await world.post(world.event(mention));
    await engine.seen("event");
    const text = "**Open** at `06:00`.\n- [Tides](https://example.com/tides)\n- *Low* at noon";
    const send = sender(engine);
    await send(mention.ts, { as: "card", card: "card-1", text });
    await send(mention.ts, { as: "post", text });
    const shown = "*Open* at `06:00`.\n• <https://example.com/tides|Tides>\n• _Low_ at noon";
    for (const method of ["chat.postEphemeral", "chat.postMessage"] as const)
      expect(world.slack.of(method).at(-1)!.body.text).toBe(shown);
  });

  it("#4187: a channel that has a bot can be chosen for another one, and only the first mention chooses", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    const { request, finished } = await world.signIn(engine);
    const words = () => engine.deliveries.map((one) => "text" in one && one.text);
    await world.post(world.event(world.direct("not a choice")));
    await world.post(world.event(world.mention("here")));
    const place = { placeId: "C0GENERAL", audience: "shared" };
    expect(await engine.seen("place", (one) => one.request === request)).toMatchObject({ place });
    await world.host.settled();
    expect(world.slack.of("chat.postEphemeral").at(-1)!.body.text).toBe(LINES.chosenLinked());
    expect(words()).toEqual([]);
    // It is chosen, so from now on a mention is for the bot that is there.
    await world.post(world.event(world.mention("go on")));
    await world.host.settled();
    expect(words()).toEqual(["go on"]);
    expect(finished.places[0]!.place.audience).toBe("private");
    const link = { kind: "link", linkId: "link-2", request, placeId: "C0GENERAL", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    await world.post(world.event(world.mention("and you?")));
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ linkId: "link-2", text: "and you?" });
  });

  it("#4187: a press counts from the linked person, once, and its card can be taken away", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    await world.post(press("link-1 card-1", "post", {}, "U0OTHER"));
    await world.post(press("link-9 card-1", "post"));
    await world.post(press("link-1 card-1", "post", { channel: { id: "C0ELSE" } }));
    await world.post(press("link-1 card-1", "delete"));
    const own = press("link-1 card-1", "post");
    await world.post(own);
    await world.post(own);
    expect(await engine.seen("event")).toMatchObject({
      kind: "press",
      card: "card-1",
      press: "post",
    });
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
    await sender(engine)("", { as: "card-gone", card: "card-1" });
    expect(world.slack.of("respond").at(-1)!.body).toMatchObject({ delete_original: true });
  });

  it("#5427: a press names the thread of its card, also where the card stands beside it", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    await world.post(press("link-1 card-1 1700.01", "post"));
    await world.post(
      press("link-1 card-2 1700.01", "post", { container: { thread_ts: "1700.02" } }),
    );
    await world.post(press("link-1 card-3 no/id", "post"));
    await world.host.settled();
    expect(engine.deliveries.map(({ threadId }) => threadId)).toEqual(["1700.01", "1700.02", ""]);
  });

  it("#5846: a press on a card whose answer waits no more says that in the card's place", async () => {
    const engine = await world.engine({ got: () => "let-go" });
    await inChannel(engine);
    await world.post(press("link-1 card-1", "post"));
    await world.host.settled();
    const { body } = world.slack.of("respond").at(-1)!;
    expect(body).toMatchObject({ text: LINES.letGo(), replace_original: true, attachments: [] });
  });

  it("#4187: a press on a card settled in Clawtrate puts that in the card's place, and leaves an offer as it is", async () => {
    const engine = await world.engine({ got: () => "duplicate" });
    await inChannel(engine);
    for (const [action, replaced] of [
      ["post", true],
      ["dont", true],
      ["new-chat", false],
    ] as const) {
      await world.post(press("link-1 card-1", action));
      await world.host.settled();
      const { body } = world.slack.of("respond").at(-1)!;
      expect(body).toMatchObject({ text: LINES.settled(), replace_original: replaced });
      if (replaced) expect(body.attachments).toEqual([]);
    }
  });

  it("#4187: a press on a card says so to its person once its link is gone, and keeps nothing", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await world.host.settled();
    world.slack.calls.length = 0;
    const kept = world.host.inRooms();
    expect(kept).not.toContain("sign-in");
    for (const action of ["post", "dont", "new-chat", "see"])
      await world.post(press("link-1 card-1", action, {}, `U0${action.toUpperCase()}`));
    // None of these is a press of ours.
    for (const [value, action] of [
      ["link-1 card-1", "delete"],
      ["link-1", "post"],
      ["", "post"],
      ["link-1 card/1", "post"],
      ["link/1 card-1", "post"],
    ] as const)
      await world.post(press(value, action));
    const ask = {
      type: "message_action",
      callback_id: "ask",
      trigger_id: "trigger-1",
      response_url: "https://hooks.slack.com/actions/T0/1/abc",
      channel: { id: "C0ELSE" },
      message: { user: ANA, text: "this", ts: world.stamp() },
    };
    await world.post(world.slackAction(ask, "U0ASKS"));
    await world.host.settled();
    expect(world.slack.calls.map(({ method }) => method)).toEqual(Array(5).fill("respond"));
    expect(world.slack.calls.map(({ body }) => body)).toMatchObject(
      [
        LINES.cardEnded(),
        LINES.cardEnded(),
        LINES.pressEnded(),
        LINES.pressEnded(),
        LINES.askNotLinked(),
      ].map((text) => ({ text, response_type: "ephemeral", replace_original: false })),
    );
    expect(world.host.inRooms()).toBe(kept);
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: the same once another bot has the channel, and someone else's press still says nothing", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    const { request } = await world.signIn(engine);
    await world.post(world.event(world.mention("here")));
    await engine.seen("place", (one) => one.request === request);
    const link = { kind: "link", linkId: "link-2", request, placeId: "C0GENERAL", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    await world.host.settled();
    world.slack.calls.length = 0;
    await world.post(press("link-2 card-2", "post", {}, "U0OTHER"));
    await world.host.settled();
    expect(world.slack.calls).toEqual([]);
    await world.post(press("link-1 card-1", "post"));
    await world.host.settled();
    expect(world.slack.calls.map(({ body }) => body.text)).toEqual([LINES.cardEnded()]);
    expect(engine.deliveries.filter(({ kind }) => kind === "press")).toEqual([]);
  });

  it("#4187: a flood of such presses gets a few answers a minute, and only so many a day", async () => {
    const said = () => world.slack.of("respond").length;
    const flood = async (user: string, presses: number) => {
      for (let i = 0; i < presses; i += 1)
        await world.post(press("link-1 card-1", "post", {}, user));
      await world.host.settled();
    };
    await flood(ANA, 20);
    expect(said()).toBe(5);
    await flood("U0BEN", 1);
    expect(said()).toBe(6);
    for (let minute = 1; minute < EVENTS_A_DAY / 5; minute += 1) {
      world.pass(MINUTE);
      await flood(ANA, 5);
    }
    expect(said()).toBe(EVENTS_A_DAY + 1);
    world.pass(MINUTE);
    await flood(ANA, 5);
    expect(said()).toBe(EVENTS_A_DAY + 1);
  });

  it("#4187: lines of the service's own are for the asking person alone", async () => {
    const engine = await world.engine({ got: () => "full" });
    await inChannel(engine);
    await world.post(world.event(world.mention("go")));
    await world.host.settled();
    expect(world.slack.of("chat.postEphemeral").map((call) => call.body)).toMatchObject([
      { user: ANA, text: LINES.busy("Otto") },
    ]);
    expect(world.slack.of("chat.postMessage")).toEqual([]);
  });
});

describe("no post shows a preview", () => {
  const text = "![a cat](https://example.com/cat.png) https://example.com";
  /** Every request that shows words, as it left for Slack. */
  const looked = () => {
    const posts = world.slack.calls.filter(({ method }) =>
      /^chat\.(post|update)|^respond$/.test(method),
    );
    for (const { method, body } of posts) {
      expect(body, method).toMatchObject({ unfurl_links: false, unfurl_media: false });
      expect(JSON.stringify(body), method).not.toMatch(/image_url|"type":"image"/);
    }
    return posts.map(({ method }) => method);
  };

  it("#4187: in a private conversation, and in an answer to 'Ask' there, Slack is told so", async () => {
    const engine = await world.engine();
    await world.link(engine);
    world.slack.next("agents.sessions.setStatus", {
      answer: { ok: false, error: "feature_disabled" },
    });
    const { ts } = world.direct("go");
    await world.post(world.event(world.direct("go", { ts })));
    await engine.seen("event");
    await world.host.settled();
    const send = sender(engine);
    await send(ts, { as: "post", text });
    await send(ts, { as: "card", card: "card-1", text });
    await send(ts, { as: "offer", card: "offer-1", text });
    await send(ts, { as: "card-gone", card: "offer-1", text });
    await send(ts, { as: "status", status: "waiting" });
    expect(looked()).toEqual([
      "chat.postMessage",
      "chat.postMessage",
      "chat.postEphemeral",
      "chat.postMessage",
      "chat.update",
      "chat.postMessage",
    ]);
    world.slack.calls.length = 0;
    const reply = "https://hooks.slack.com/actions/T0/1/abc";
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: reply,
        channel: { id: "C0ELSE" },
        message: { user: ANA, text: "this", ts: world.stamp() },
      }),
    );
    await world.host.settled();
    for (const what of [
      { as: "post", text },
      { as: "offer", card: "offer-2", text },
    ])
      await engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId: "link-1",
        threadId: "",
        at: world.now(),
        reply,
        what,
      });
    expect(looked()).toEqual(["respond", "respond", "respond"]);
  });

  it("#4187: in a channel Slack is told so for the post, its card and every line", async () => {
    const engine = await world.engine({ got: () => "full" });
    await inChannel(engine);
    const mention = world.mention("go");
    await world.post(world.event(mention));
    await world.host.settled();
    const send = sender(engine);
    await send(mention.ts, { as: "card", card: "card-1", text });
    await send(mention.ts, { as: "post", text });
    await send(mention.ts, { as: "offer", card: "offer-1", text });
    expect(looked()).toEqual([
      "chat.postEphemeral",
      "chat.postEphemeral",
      "chat.postMessage",
      "chat.postEphemeral",
    ]);
  });
});

describe("a private conversation", () => {
  it("#4187: an offer stays, and loses its button once it is settled", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const message = world.direct("my calendar?");
    await world.post(world.event(message));
    await engine.seen("event");
    const send = sender(engine);
    const text = "This chat can't use your accounts any more.";
    await send(message.ts, { as: "offer", card: "offer-1", text });
    const posted = world.slack.of("chat.postMessage").at(-1)!;
    expect(posted.body).toMatchObject({ channel: "D0ANA", thread_ts: message.ts, text });
    expect(JSON.stringify(posted.body.attachments)).toContain(LINES["new-chat"]());
    await world.post(
      press("link-1 offer-1", "new-chat", {
        channel: { id: "D0ANA" },
        container: { thread_ts: message.ts },
      }),
    );
    expect(await engine.seen("event", (one) => one.kind === "press")).toMatchObject({
      press: "new-chat",
      card: "offer-1",
      threadId: message.ts,
    });
    // The service kept where it stands and none of its words, also over a restart.
    expect(world.host.everything()).not.toContain("accounts");
    await send(message.ts, { as: "card-gone", card: "offer-1", text });
    expect(world.slack.of("chat.update")[0]!.body).toMatchObject({ text, attachments: [] });
  });

  it("#4187: a waiting line goes when the wait is over", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const message = world.direct("delete it");
    await world.post(world.event(message));
    await engine.seen("event");
    const send = sender(engine);
    await send(message.ts, { as: "status", status: "waiting" });
    expect(world.slack.of("chat.postMessage").at(-1)!.body.text).toBe(LINES.waiting("Otto"));
    await send(message.ts, { as: "status", status: "working" });
    expect(world.slack.of("chat.delete")).toHaveLength(1);
  });

  it("#4187: one stuck thread holds up no other, and its own posts keep their order", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const [one, two] = [world.direct("one"), world.direct("two")];
    await world.post(world.event(one));
    await world.post(world.event(two));
    await engine.seen("event", (event: ChatDelivery) => event.threadId === two.ts);
    await world.host.settled();
    const send = sender(engine);
    const done: string[] = [];
    const release = world.slack.hold(one.ts);
    const stuck = [
      send(one.ts, { as: "post", text: "a" }).then(() => done.push("a")),
      send(one.ts, { as: "post", text: "b" }).then(() => done.push("b")),
    ];
    const texts = () => world.slack.of("chat.postMessage").map(({ body }) => body.text);
    await vi.waitFor(() => expect(texts()).toEqual(["a"]), { timeout: 5_000 });
    await send(two.ts, { as: "post", text: "c" }).then(() => done.push("c"));
    expect(done).toEqual(["c"]);
    expect(texts()).toEqual(["a", "c"]);
    release();
    await Promise.all(stuck);
    expect(done).toEqual(["c", "a", "b"]);
    expect(texts()).toEqual(["a", "c", "b"]);
  });

  it("#4187: a send under way when the service stops is unsure for ever, and never made again", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    await world.link(engine);
    const message = world.direct("go");
    await world.post(world.event(message));
    await engine.seen("event");
    await world.host.settled();
    // Slack has it, and the service stops before it hears so.
    const release = world.slack.hold(message.ts);
    void sender(engine)(message.ts, { as: "post", text: "once" }, "send-1");
    while (world.slack.of("chat.postMessage").length === 0)
      await new Promise((resolve) => setTimeout(resolve, 5));
    await world.restart();
    release();
    const again = await world.engine({}, own);
    expect(await sender(again)(message.ts, { as: "post", text: "once" }, "send-1")).toMatchObject({
      value: { outcome: "uncertain" },
    });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
  });

  it("#4187: two people in one workspace, and two workspaces on one engine, stay apart", async () => {
    const first = await world.engine();
    const second = await world.engine();
    await world.link(first);
    await world.link(second, { user: "U0BEN", linkId: "link-2" });
    await world.link(first, { team: "T0TWO", linkId: "link-3" });
    await world.post(world.event(world.direct("from Ben", {}, "U0BEN")));
    await world.post(world.event(world.direct("from two"), { team_id: "T0TWO" }));
    expect(await second.seen("event")).toMatchObject({ linkId: "link-2", text: "from Ben" });
    const third = await first.seen("event");
    expect(third).toMatchObject({ linkId: "link-3", workspaceId: "T0TWO" });
    // One engine's word about another one's link counts for nothing.
    await second.call({ kind: "end", linkId: "link-1" });
    const post = { as: "post", text: "no" };
    expect(await sender(second)("1700000001.000200", post)).toMatchObject({
      value: { outcome: "failed", why: "not-linked" },
    });
    await first.call({ kind: "end", linkId: "link-1" });
    // Ben is still linked there, so the workspace's sign-in stays.
    expect(world.slack.of("auth.revoke")).toEqual([]);
    await second.call({ kind: "end", linkId: "link-2" });
    expect(world.slack.of("auth.revoke").map((call) => call.token)).toEqual([
      `Bearer xoxb-${TEAM}`,
    ]);
  });
});

describe("a bot unlinked", () => {
  const end = (engine: StandInEngine, linkId = "link-1") => engine.call({ kind: "end", linkId });
  const calls = () =>
    world.slack.calls.map(({ method, body }) => [method, body.channel, body.user, body.text]);
  const line = LINES.unlinked();
  const REVOKED = ["auth.revoke", undefined, undefined, undefined];
  const later = async () => {
    world.pass(15 * MINUTE);
    await world.host.tick();
    await world.host.settled();
  };

  it("#4187: is said once in the person's own conversation, just before the sign-in goes", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await world.post(world.event(world.direct("hello")));
    await world.host.settled();
    world.slack.calls.length = 0;
    const release = world.slack.hold("undefined");
    const ended = end(engine);
    // The question was still open, so the sign that the bot works goes with it.
    await vi.waitFor(() => expect(calls()).toHaveLength(2), { interval: 5 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls()).toHaveLength(2);
    expect(world.slack.calls[0]!.body).toMatchObject({ channel_id: "D0ANA", status: "active" });
    release();
    expect(await ended).toMatchObject({ ok: true, value: null });
    expect(await end(engine)).toMatchObject({ ok: true, value: null });
    await later();
    expect(calls().slice(1)).toEqual([["chat.postMessage", "D0ANA", undefined, line], REVOKED]);
  });

  it("#4187: or in the channel, where only that person sees it, and once for each place", async () => {
    const engine = await world.engine();
    await inChannel(engine);
    await world.link(engine, { linkId: "link-2" });
    world.slack.calls.length = 0;
    await end(engine, "link-2");
    await world.host.settled();
    expect(calls()).toEqual([["chat.postMessage", ANA, undefined, line]]);
    await end(engine);
    expect(calls().slice(1)).toEqual([["chat.postEphemeral", "C0GENERAL", ANA, line], REVOKED]);
  });

  it("#4187: is said to its own person at once, and nobody hears of someone else's", async () => {
    const engine = await world.engine();
    const other = await world.engine();
    await world.link(engine);
    await world.link(other, { user: "U0BEN", linkId: "link-2" });
    world.slack.calls.length = 0;
    await end(engine);
    await world.host.settled();
    expect(calls()).toEqual([["chat.postMessage", ANA, undefined, line]]);
    world.pass(40_000);
    await end(other, "link-2");
    expect(calls().slice(1)).toEqual([["chat.postMessage", "U0BEN", undefined, line], REVOKED]);
  });

  it("#4187: waits for every line before the sign-in goes when several end together", async () => {
    const engine = await world.engine();
    const other = await world.engine();
    await world.link(engine);
    await world.link(other, { user: "U0BEN", linkId: "link-2" });
    world.slack.calls.length = 0;
    const release = world.slack.hold("undefined");
    const first = end(engine);
    await vi.waitFor(() => expect(calls()).toHaveLength(1), { interval: 5 });
    // The second one's line fails at once, while the first is still on its way.
    world.slack.next("chat.postMessage", { status: 500 });
    const second = end(other, "link-2");
    await vi.waitFor(() => expect(world.slack.refused).toHaveLength(1), { interval: 5 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(world.slack.of("auth.revoke")).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(calls()).toEqual([["chat.postMessage", ANA, undefined, line], REVOKED]);
  });

  it("#4187: isn't said while its person is linking another, nor once that took its place", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const { request, finished } = await world.signIn(engine);
    world.slack.calls.length = 0;
    await end(engine);
    await world.host.settled();
    expect(calls()).toEqual([]);
    const { placeId } = finished.places[0]!.place;
    const again = { kind: "link", linkId: "link-2", request, placeId, face: FACE };
    expect(await engine.call(again)).toMatchObject({ ok: true });
    await world.link(engine, { linkId: "link-3" });
    world.slack.calls.length = 0;
    await end(engine, "link-2");
    await world.host.settled();
    expect(calls()).toEqual([]);
  });

  it("#4187: isn't said again when Slack has to be asked again, also after a restart", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    await world.link(engine);
    world.slack.calls.length = 0;
    world.slack.next("auth.revoke", { status: 500 }, { status: 500 }, { status: 500 });
    const refused = () => world.slack.refused.filter((method) => method === "auth.revoke").length;
    expect(await end(engine)).toMatchObject({ value: { revoking: true } });
    expect(refused()).toBe(1);
    await later();
    expect(refused()).toBe(2);
    await world.restart();
    expect(await end(await world.engine({}, own))).toMatchObject({ value: { revoking: true } });
    await later();
    expect(refused()).toBe(3);
    await later();
    expect(calls()).toEqual([["chat.postMessage", ANA, undefined, line], REVOKED]);
  });

  it("#4187: never holds up the end of the sign-in, whatever Slack says or doesn't say", async () => {
    const engine = await world.engine();
    await world.link(engine);
    world.slack.calls.length = 0;
    const release = world.slack.hold("undefined");
    const began = performance.now();
    expect(await end(engine)).toMatchObject({ ok: true, value: null });
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(calls()).toEqual([["chat.postMessage", ANA, undefined, line], REVOKED]);
    release();
    for (const turn of [{ status: 429, headers: { "retry-after": "1" } }, { status: 500 }]) {
      await world.link(engine);
      world.slack.calls.length = 0;
      world.slack.refused.length = 0;
      world.slack.next("chat.postMessage", turn);
      expect(await end(engine)).toMatchObject({ ok: true, value: null });
      expect(world.slack.refused).toEqual(["chat.postMessage"]);
      expect(calls()).toEqual([REVOKED]);
    }
  });

  it("#4187: leaves the sign-in to someone who begins to link while it is said", async () => {
    const engine = await world.engine();
    const other = await world.engine();
    await world.link(engine);
    const started = await other.call({ kind: "start", service: "slack" });
    const { request, url } = (started as { value: ChatStarted }).value;
    const { there, cookie } = await world.open(url);
    const state = there!.searchParams.get("state")!;
    const { code } = await world.comeBack(state, cookie, world.approve("U0BEN"));
    const release = world.slack.hold("undefined");
    const ended = end(engine);
    await vi.waitFor(() => expect(world.slack.of("chat.postMessage")).toHaveLength(1), {
      interval: 5,
    });
    expect(await other.call({ kind: "finish", request, code })).toMatchObject({ ok: true });
    release();
    expect(await ended).toMatchObject({ ok: true, value: null });
    await world.host.settled();
    expect(world.slack.of("auth.revoke")).toEqual([]);
    expect(world.host.everything()).toContain("sign-in");
  });

  it("#4187: isn't said when the app was removed at Slack, or its sign-in had ended", async () => {
    for (const event of [
      { type: "app_uninstalled" },
      { type: "tokens_revoked", tokens: { bot: [BOT] } },
    ]) {
      const engine = await world.engine();
      await world.link(engine);
      world.slack.calls.length = 0;
      world.pass(5_000);
      await world.post(world.event(event));
      await world.host.settled();
      await end(engine);
      await later();
      expect(calls()).toEqual([]);
    }
  });
});
