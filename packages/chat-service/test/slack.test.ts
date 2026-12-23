import type { ChatDelivery } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS_A_MINUTE } from "../src/installation-room.ts";
import { createDiscord, DISCORD_TIMEOUT_MS } from "../src/discord.ts";
import { createSlack, SLACK_TIMEOUT_MS, toSlackText, type SlackMethod } from "../src/slack.ts";
import { LINES } from "../src/words.ts";
import { engineKey, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, FACE, TEAM, type World } from "./world.ts";

let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(() => world.close());

const texts = (method: string) => world.slack.of(method).map((call) => call.body.text);

describe("a message from Slack", () => {
  it("#4187: goes from the private conversation to the engine, and its answer comes back", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    const message = world.direct("What's the plan for today?");
    const answered = await world.post(world.event(message));
    expect(answered.status).toBe(200);
    const delivery = await engine.seen("event");
    expect(delivery).toMatchObject({
      linkId,
      kind: "message",
      text: "What's the plan for today?",
      threadId: message.ts,
      placeId: ANA,
      senderId: ANA,
      audience: "private",
      files: [],
    });
    await world.host.settled();
    expect(world.slack.of("agents.sessions.setStatus").at(-1)!.body).toMatchObject({
      channel_id: "D0ANA",
      thread_ts: message.ts,
      status: "processing",
      username: "Otto",
      icon_url: FACE.picture,
    });
    const send = {
      kind: "send",
      linkId,
      threadId: delivery.threadId,
      at: world.now(),
    };
    expect(
      await engine.call({
        ...send,
        sendId: world.sendId(),
        what: { as: "post", text: "**Two** things: [one](https://example.com/a) and <!channel>" },
      }),
    ).toMatchObject({ ok: true, value: { outcome: "posted" } });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
    expect(world.slack.of("chat.postMessage")[0]!.body).toMatchObject({
      channel: "D0ANA",
      thread_ts: message.ts,
      text: "*Two* things: <https://example.com/a|one> and &lt;!channel&gt;",
      unfurl_links: false,
      unfurl_media: false,
      username: "Otto",
    });
    await engine.call({
      ...send,
      sendId: world.sendId(),
      what: { as: "status", status: "done" },
    });
    expect(world.slack.of("agents.sessions.setStatus").at(-1)!.body.status).toBe("active");
    expect(world.slack.unknown).toEqual([]);
  });

  it("#4187: sent again by Slack starts nothing again, also after a restart", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    await world.link(engine);
    const sent = world.event(world.direct("once"));
    await Promise.all([world.post(sent), world.post(sent), world.post(sent)]);
    await engine.seen("event");
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
    await world.restart();
    const again = await world.engine({}, own);
    expect(again.ready.links).toEqual(["link-1"]);
    expect((await world.post(sent)).status).toBe(200);
    await world.host.settled();
    expect(again.deliveries).toEqual([]);
    expect(world.slack.of("agents.sessions.setStatus")).toHaveLength(1);
  });

  it("#4187: of a bot, an edit, a join or our own post is ignored", async () => {
    const engine = await world.engine();
    await world.link(engine);
    for (const more of [
      { bot_id: "B0OTHER" },
      { subtype: "bot_message" },
      { subtype: "message_changed" },
      { subtype: "message_deleted" },
      { subtype: "channel_join" },
      { user: "U0BOT" },
      { edited: { user: ANA, ts: "1" } },
    ])
      await world.post(world.event(world.direct("not for the bot", more)));
    await world.post(world.event(world.direct("with a file", { subtype: "file_share" })));
    expect(await engine.seen("event")).toMatchObject({ text: "with a file" });
    // An answer in a thread that the person also showed in the conversation.
    await world.post(world.event(world.direct("for all", { subtype: "thread_broadcast" })));
    await world.host.settled();
    expect(engine.deliveries).toMatchObject([{ text: "with a file" }, { text: "for all" }]);
    expect(world.slack.of("agents.sessions.setStatus")).toHaveLength(2);
  });

  it("#4187: from someone who isn't linked reaches no engine and gets one line an hour", async () => {
    const engine = await world.engine();
    await world.link(engine);
    for (let i = 0; i < 3; i += 1)
      await world.post(world.event(world.mention("let me in", {}, "U0OTHER")));
    await world.host.settled();
    expect(world.slack.of("chat.postEphemeral")).toHaveLength(1);
    expect(world.slack.of("chat.postEphemeral")[0]!.body).toMatchObject({
      user: "U0OTHER",
      text: LINES.notLinked(),
    });
    world.pass(61 * 60_000);
    await world.post(world.event(world.mention("let me in", {}, "U0OTHER")));
    await world.host.settled();
    expect(world.slack.of("chat.postEphemeral")).toHaveLength(2);
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: in a conversation shared with another company is never private", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await world.post(world.event(world.direct("hello"), { is_ext_shared_channel: true }));
    expect((await engine.seen("event")).audience).toBe("shared");
    // Stop comes without that sign, and the place is still the same one.
    const stop = {
      type: "agent_session_stopped",
      channel: "D0ANA",
      thread_ts: "1700000001.000200",
    };
    await world.post(world.event({ ...stop, user: ANA }));
    await world.host.settled();
    expect(engine.deliveries.map(({ audience }) => audience)).toEqual(["shared", "shared"]);
  });

  it("#4187: Stop goes to the engine from the linked person alone", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const stop = {
      type: "agent_session_stopped",
      channel: "D0ANA",
      thread_ts: "1700000001.000200",
    };
    await world.post(world.event({ ...stop, user: "U0OTHER" }));
    await world.post(world.event({ ...stop, user: ANA }));
    expect(await engine.seen("event")).toMatchObject({ kind: "stop", threadId: stop.thread_ts });
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#4187: 'Ask' on a message goes to the engine with whose words they are, and is answered privately", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    const response = "https://hooks.slack.com/actions/T0/1/abc";
    const ask = (trigger: string, author: string) =>
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: trigger,
        response_url: response,
        channel: { id: "C0NEVERADDED" },
        message: { user: author, text: "ship it on Friday", ts: "1700000009.000200" },
      });
    await world.post(ask("trigger-1", "U0OTHER"));
    const delivery = await engine.seen("event");
    expect(delivery).toMatchObject({
      kind: "ask",
      own: false,
      text: "ship it on Friday",
      audience: "private",
      reply: { token: response },
    });
    await world.host.settled();
    expect(texts("respond")).toEqual([LINES.working("Otto")]);
    const answer = await engine.call({
      kind: "send",
      sendId: world.sendId(),
      linkId,
      threadId: delivery.threadId,
      at: world.now(),
      reply: delivery.reply!.token,
      what: { as: "post", text: "It is about the release." },
    });
    expect(answer).toMatchObject({ value: { outcome: "posted" } });
    expect(texts("respond").at(-1)).toBe("It is about the release.");
    // An address that isn't Slack's gets nothing.
    const elsewhere = await engine.call({
      kind: "send",
      sendId: world.sendId(),
      linkId,
      threadId: delivery.threadId,
      at: world.now(),
      reply: "https://example.com/hook",
      what: { as: "post", text: "nowhere" },
    });
    expect(elsewhere).toMatchObject({ value: { outcome: "failed", why: "refused" } });
    expect(world.slack.of("chat.postMessage")).toEqual([]);
    expect(world.slack.unknown).toEqual([]);
    await world.post(ask("trigger-2", ANA));
    expect(
      await engine.seen("event", (one: ChatDelivery) => one.kind === "ask" && one.own),
    ).toBeDefined();
  });

  it("#4187: Stop gets through also after more messages than a minute allows", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const one = world.direct("again");
    for (let i = 0; i <= EVENTS_A_MINUTE; i += 1)
      await world.post(world.event({ ...one, ts: world.stamp() }));
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(EVENTS_A_MINUTE);
    const stop = { type: "agent_session_stopped", channel: one.channel, user: ANA };
    await world.post(world.event({ ...stop, thread_ts: one.ts }));
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ kind: "stop" });
  });

  it("#4187: an answer goes to no address Slack didn't give, and waiting is said at the one it gave", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    const reply = "https://hooks.slack.com/actions/T0/1/abc";
    const send = (to: string, what: object) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId: "1700000009.000200",
        at: world.now(),
        reply: to,
        what,
      });
    const post = { as: "post", text: "here" };
    const late = { value: { outcome: "failed", why: "too-late" } };
    expect(await send(reply, post)).toMatchObject(late);
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: reply,
        channel: { id: "C0ELSE" },
        message: { user: ANA, text: "this", ts: "1700000009.000200" },
      }),
    );
    await world.host.settled();
    expect(await send(`${reply}d`, post)).toMatchObject(late);
    expect(await send(reply, { as: "status", status: "waiting" })).toMatchObject({
      value: { outcome: "posted" },
    });
    expect(texts("respond")).toEqual([LINES.working("Otto"), LINES.waiting("Otto")]);
    world.pass(30 * 60_000);
    expect(await send(reply, post)).toMatchObject(late);
    expect(world.host.everything()).not.toContain("hooks.slack.com");
  });

  it("#4187: 'Ask' in someone else's conversation doesn't change where the bot's posts go", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: "https://hooks.slack.com/actions/T0/1/abc",
        channel: { id: "D0COLLEAGUE" },
        message: { user: "U0OTHER", text: "are you coming?", ts: "1700000009.000200" },
      }),
    );
    await engine.seen("event");
    await world.host.settled();
    const send = {
      kind: "send",
      sendId: world.sendId(),
      linkId,
      threadId: "",
      at: world.now(),
      what: { as: "post", text: "Your backup is done." },
    };
    expect(await engine.call(send)).toMatchObject({ value: { outcome: "posted" } });
    expect(world.slack.of("chat.postMessage").map(({ body }) => body.channel)).toEqual([ANA]);
  });

  it("#4187: the app removed at Slack ends its links, also for an engine that was away", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    engine.socket.close();
    await engine.closed;
    world.pass(5_000);
    await world.post(world.event({ type: "app_uninstalled" }));
    await world.host.settled();
    const again = await world.engine({}, own);
    expect(again.ready).toMatchObject({ links: [], ended: [{ linkId, why: "app-removed" }] });
    expect(world.host.everything()).not.toMatch(/sign-in|sealed/);
    expect(world.slack.of("auth.revoke")).toEqual([]);
  });
});

describe("a visible sign", () => {
  it("#4187: an engine that is away is said at once, and nothing shows that it works", async () => {
    const engine = await world.engine();
    await world.link(engine);
    engine.socket.close();
    await engine.closed;
    const began = performance.now();
    await world.post(world.event(world.direct("anyone there?")));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([LINES.unreachable("Otto")]);
    expect(world.slack.calls.at(-1)!.at - began).toBeLessThan(2_500);
    expect(world.slack.of("agents.sessions.setStatus")).toEqual([]);
  });

  it("#4187: a bot that is done at once leaves no sign that it still works", async () => {
    const sent: Promise<unknown>[] = [];
    const say = (what: object, { linkId, threadId }: ChatDelivery) =>
      sent.push(
        engine.call({
          kind: "send",
          sendId: world.sendId(),
          linkId,
          threadId,
          at: world.now(),
          what,
        }),
      );
    // All of it leaves before the engine has even said that it runs.
    const engine: StandInEngine = await world.engine({
      got: (delivery) => {
        say({ as: "post", text: "done" }, delivery);
        say({ as: "status", status: "done" }, delivery);
        return "running";
      },
    });
    await world.link(engine);
    world.slack.calls.length = 0;
    await world.post(world.event(world.direct("quick")));
    await engine.seen("event");
    await Promise.all(sent);
    await world.host.settled();
    expect(world.slack.calls.map(({ body, method }) => body.status ?? method)).toEqual([
      "processing",
      "chat.postMessage",
      "active",
    ]);
  });

  it("#4187: an engine that says nothing is given up in time, and its late word starts nothing", async () => {
    const engine = await world.engine({ got: () => null });
    const linkId = await world.link(engine);
    const began = performance.now();
    await world.post(world.event(world.direct("hello?")));
    const { eventId } = await engine.seen("event");
    await world.host.settled();
    const line = world.slack.of("chat.postMessage").at(-1)!;
    expect(line.body.text).toBe(LINES.unreachable("Otto"));
    expect(line.at - began).toBeLessThan(2_500);
    // The working line was there meanwhile, and is gone.
    expect(world.slack.of("agents.sessions.setStatus").map((call) => call.body.status)).toEqual([
      "processing",
      "active",
    ]);
    engine.send({ t: "got", linkId, eventId, result: "running" });
    expect(await engine.seen("late")).toMatchObject({ linkId, eventId });
  });

  it("#4187: an engine cut off in the middle is said in time, and the message isn't handed over again", async () => {
    const own = engineKey();
    const engine = await world.engine({ got: () => null }, own);
    await world.link(engine);
    const began = performance.now();
    const message = world.event(world.direct("are you still there?"));
    await world.post(message);
    await engine.seen("event");
    engine.socket.terminate();
    await engine.closed;
    const again = await world.engine({}, own);
    await world.host.settled();
    const line = world.slack.of("chat.postMessage").at(-1)!;
    expect(line.body.text).toBe(LINES.unreachable("Otto"));
    expect(line.at - began).toBeLessThan(2_500);
    await world.post(message);
    await world.post(world.event(world.direct("and now?")));
    expect(await again.seen("event")).toMatchObject({ text: "and now?" });
    await world.host.settled();
    expect(again.deliveries).toHaveLength(1);
  });

  it("#4187: messages that come out of order each keep their own thread and time", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const early = world.direct("first");
    const late = world.direct("second");
    await world.post(world.event(late));
    await world.post(world.event(early));
    await world.host.settled();
    expect(
      engine.deliveries.map((one) => [one.threadId, one.sentAt, "text" in one && one.text]),
    ).toEqual([
      [late.ts, Number(late.ts) * 1000, "second"],
      [early.ts, Number(early.ts) * 1000, "first"],
    ]);
  });

  it("#4187: a word from an engine that comes after the service restarted is answered with late", async () => {
    const own = engineKey();
    const engine = await world.engine({ got: () => null }, own);
    const linkId = await world.link(engine);
    await world.post(world.event(world.direct("go")));
    const { eventId } = await engine.seen("event");
    await world.restart();
    const again = await world.engine({}, own);
    again.send({ t: "got", linkId, eventId, result: "duplicate" });
    again.send({ t: "got", linkId, eventId: "ended-1", result: "running" });
    again.send({ t: "got", linkId, eventId, result: "running" });
    await again.seen("late");
    expect(again.frames.filter(({ t }) => t === "late")).toMatchObject([{ linkId, eventId }]);
  });

  it("#4187: an engine that says twice what it took isn't stopped", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    await world.post(world.event(world.direct("go")));
    const { eventId } = await engine.seen("event");
    await world.host.settled();
    engine.send({ t: "got", linkId, eventId, result: "running" });
    await engine.call({ kind: "cancel", request: `${engine.id}.none` });
    expect(engine.frames.filter(({ t }) => t === "late")).toEqual([]);
  });

  it("#4187: where Slack doesn't take the working line, the service says it in a line", async () => {
    const engine = await world.engine();
    await world.link(engine);
    world.slack.next("agents.sessions.setStatus", {
      answer: { ok: false, error: "feature_disabled" },
    });
    await world.post(world.event(world.direct("go")));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([LINES.working("Otto")]);
  });

  it.each([
    ["waiting", LINES.waiting("Otto")],
    ["refused", LINES.refused("Otto")],
    ["full", LINES.busy("Otto")],
    ["gone", LINES.gone("Otto")],
  ] as const)("#4187: what the engine says is said there: %s", async (result, line) => {
    const engine = await world.engine({ got: () => result });
    await world.link(engine);
    await world.post(world.event(world.direct("go")));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([line]);
  });
});

describe("a post", () => {
  const own = engineKey();
  const ready = async () => {
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    await world.post(world.event(world.direct("go")));
    const { threadId } = await engine.seen("event");
    await world.host.settled();
    const send = (sendId: string, text = "done", more: object = {}) =>
      engine.call({
        kind: "send",
        sendId,
        linkId,
        threadId,
        at: world.now(),
        what: { as: "post", text },
        ...more,
      });
    return { engine, linkId, send, threadId };
  };

  it("#4187: is made once for each id, whatever became of the first try", async () => {
    const { send } = await ready();
    world.slack.next("chat.postMessage", { drop: true });
    const first = await send("one");
    expect(first).toMatchObject({ value: { outcome: "uncertain" } });
    expect(await send("one")).toMatchObject({ value: { outcome: "uncertain" } });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
    const [a, b] = await Promise.all([send("two"), send("two")]);
    expect([a, b]).toMatchObject([
      { value: { outcome: "posted" } },
      { value: { outcome: "posted" } },
    ]);
    expect(world.slack.of("chat.postMessage")).toHaveLength(2);
  });

  it("#4187: in a private conversation leaves no note of its thread, which nobody would read", async () => {
    const { send } = await ready();
    expect(await send("one")).toMatchObject({ value: { outcome: "posted" } });
    expect(world.host.everything()).toContain('"key":"send:one"');
    expect(world.host.everything()).not.toContain('"key":"thread:');
  });

  it("#4187: a late repeat of 'done' doesn't end the next question of its thread", async () => {
    const { engine, send, threadId } = await ready();
    const done = { what: { as: "status", status: "done" } };
    expect(await send("done-1", "", done)).toMatchObject({ value: { outcome: "posted" } });
    await world.post(world.event(world.direct("and then?", { thread_ts: threadId })));
    await engine.seen("event", (one) => "text" in one && one.text === "and then?");
    await world.host.settled();
    await world.restart();
    const again = await world.engine({}, own);
    const late = { kind: "send", sendId: "done-1", linkId: "link-1", threadId, at: world.now() };
    expect(await again.call({ ...late, ...done })).toMatchObject({ value: { outcome: "posted" } });
    const signs = world.slack.of("agents.sessions.setStatus").map(({ body }) => body.status);
    expect(signs).toEqual(["processing", "active", "processing"]);
  });

  it("#4187: a card that is gone is said by its own id, so a repeat changes nothing", async () => {
    const { send } = await ready();
    const offer = { what: { as: "offer", card: "card-1", text: "A new chat?" } };
    expect(await send("offer", "", offer)).toMatchObject({ value: { outcome: "posted" } });
    const gone = { what: { as: "card-gone", card: "card-1", text: "A new chat began." } };
    expect(await send("gone", "", gone)).toMatchObject({ value: { outcome: "posted" } });
    expect(await send("gone", "", gone)).toMatchObject({ value: { why: "too-late" } });
    expect(world.slack.of("chat.update")).toHaveLength(1);
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
    expect(world.host.everything()).not.toContain('"key":"send:gone"');
  });

  it("#4187: is tried once more only where Slack said it took nothing", async () => {
    const { send } = await ready();
    const busy = { status: 429, headers: { "retry-after": "1" } };
    world.slack.next("chat.postMessage", busy);
    expect(await send("one")).toMatchObject({ value: { outcome: "posted" } });
    world.slack.next("chat.postMessage", busy, busy);
    expect(await send("two")).toMatchObject({ value: { outcome: "failed", why: "slow-down" } });
    world.slack.next("chat.postMessage", { status: 500 });
    expect(await send("three")).toMatchObject({ value: { outcome: "uncertain" } });
    expect(world.slack.of("chat.postMessage")).toHaveLength(1);
  });

  it("#4187: doesn't go out after its link ended while Slack made it wait", async () => {
    const { engine, linkId, send } = await ready();
    // Someone else's link keeps the workspace's sign-in alive.
    const other = await world.engine();
    await world.link(other, { user: "U0BEN", linkId: "link-2" });
    world.slack.next("chat.postMessage", { status: 429, headers: { "retry-after": "1" } });
    const sent = send("one");
    await vi.waitFor(() => expect(world.slack.refused).toEqual(["chat.postMessage"]), {
      timeout: 5_000,
    });
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ ok: true });
    expect(await sent).toMatchObject({ value: { outcome: "failed", why: "not-linked" } });
    expect(world.slack.of("chat.postMessage")).toEqual([]);
  });

  it("#4187: under an id older than half a day is refused", async () => {
    const { send } = await ready();
    const old = { at: world.now() - 13 * 60 * 60_000 };
    expect(await send("one", "done", old)).toMatchObject({
      value: { outcome: "failed", why: "too-late" },
    });
    expect(world.slack.of("chat.postMessage")).toEqual([]);
  });

  it("#4187: the last link ended revokes the sign-in and deletes it, and nothing goes out any more", async () => {
    const { engine, linkId, send } = await ready();
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ ok: true });
    expect(world.slack.of("auth.revoke")).toHaveLength(1);
    expect(world.host.everything()).not.toMatch(/sign-in|sealed/);
    expect(await send("one")).toMatchObject({ value: { outcome: "failed", why: "not-linked" } });
  });
});

describe("a removal", () => {
  it("#4187: is confirmed to the engine, and again when it asks again", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ ok: true, value: null });
    expect(world.host.everything()).not.toMatch(/link-1/);
    // The first answer may have been lost with the socket.
    const again = await world.engine({}, own);
    expect(again.ready.links).toEqual([]);
    expect(await again.call({ kind: "end", linkId })).toMatchObject({ ok: true, value: null });
  });

  it("#4187: an unlink says while Slack still holds the sign-in, and the engine hears once it doesn't", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const end = { kind: "end", linkId: await world.link(engine) };
    world.slack.next("auth.revoke", { status: 500 }, { status: 500 });
    expect(await engine.call(end)).toMatchObject({ ok: true, value: { revoking: true } });
    // The same after a lost answer.
    expect(await engine.call(end)).toMatchObject({ ok: true, value: { revoking: true } });
    engine.socket.terminate();
    for (let i = 0; i < 2; i += 1) {
      world.pass(15 * 60_000);
      await world.host.tick();
      await world.host.settled();
    }
    expect(world.host.everything()).not.toContain("sign-in");
    const again = await world.engine({}, own);
    const over = await again.seen("revoked");
    expect(over).toEqual({ t: "revoked", service: "slack", workspaceId: TEAM });
    expect(await again.call(end)).toMatchObject({ ok: true, value: null });
    expect(again.frames.filter(({ t }) => t === "unrevoked")).toEqual([]);
  });

  it("#4187: nor does it wait any longer once the workspace is linked again, only begun isn't enough", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    world.slack.next("auth.revoke", { status: 500 });
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ value: { revoking: true } });
    const other = await world.engine();
    const { request, finished } = await world.signIn(other, "U0BEN");
    await world.host.settled();
    expect(engine.frames.filter(({ t }) => t === "revoked")).toEqual([]);
    const { placeId } = finished.places[0]!.place;
    const link = { kind: "link", linkId: "link-2", request, placeId, face: FACE };
    expect(await other.call(link)).toMatchObject({ ok: true });
    expect(await engine.seen("revoked")).toMatchObject({ workspaceId: TEAM });
    // That one's own end is its own matter.
    expect(await other.call({ kind: "end", linkId: "link-2" })).toMatchObject({ value: null });
  });

  it("#4187: the engine hears when Slack never confirmed the end of the sign-in, also later", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    const never = Array.from({ length: 12 }, () => ({ status: 500 }));
    world.slack.next("auth.revoke", ...never);
    await engine.call({ kind: "end", linkId });
    for (let i = 0; i < 12; i += 1) {
      expect(world.host.everything()).toContain("sign-in");
      world.pass(15 * 60_000);
      await world.host.tick();
      await world.host.settled();
      if (!world.host.everything().includes("sign-in")) break;
    }
    expect(world.host.everything()).not.toContain("sign-in");
    expect(await engine.seen("unrevoked")).toMatchObject({ service: "slack", workspaceId: TEAM });
    const again = await world.engine({}, own);
    expect(await again.seen("unrevoked")).toMatchObject({ workspaceId: TEAM });
  });
});

describe("the word that a sign-in is over", () => {
  /** Slack is asked again and again, until nothing is left to ask about. */
  const later = async () => {
    for (let i = 0; i < 12; i += 1) {
      world.pass(15 * 60_000);
      await world.host.tick();
      await world.host.settled();
    }
  };

  it("#4187: reaches its engine later when it couldn't be told at once, also that it never ended", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    for (const [word, failures] of [
      ["revoked", 1],
      ["unrevoked", 12],
    ] as const) {
      const linkId = await world.link(engine, { linkId: `link-${word}` });
      world.slack.next("auth.revoke", ...Array.from({ length: failures }, () => ({ status: 500 })));
      world.host.lost.add(word);
      expect(await engine.call({ kind: "end", linkId })).toMatchObject({
        value: { revoking: true },
      });
      await later();
      expect(world.host.everything()).not.toContain("sign-in");
      expect(world.host.everything()).toContain('"key":"tell:');
      expect(engine.frames.filter(({ t }) => t === word)).toEqual([]);
      world.host.lost.clear();
      await later();
      expect(await engine.seen(word)).toMatchObject({ service: "slack", workspaceId: TEAM });
      expect(world.host.everything()).not.toContain('"key":"tell:');
      expect(engine.frames.filter(({ t }) => t === word)).toHaveLength(1);
    }
  });

  it("#4187: says that Slack may still hold one the service can't open any more", async () => {
    const own = engineKey();
    const linkId = await world.link(await world.engine({}, own));
    await world.restart(8);
    const engine = await world.engine({}, own);
    expect(await engine.call({ kind: "end", linkId })).toMatchObject({ value: { revoking: true } });
    await later();
    expect(await engine.seen("unrevoked")).toMatchObject({ service: "slack", workspaceId: TEAM });
    expect(engine.frames.filter(({ t }) => t === "revoked")).toEqual([]);
    expect(world.slack.of("auth.revoke")).toEqual([]);
    expect(world.host.everything()).not.toContain("sign-in");
  });
});

describe("what leaves for Slack", () => {
  it("#4187: a method that isn't on the list never leaves", async () => {
    let left = 0;
    const slack = createSlack((async () => {
      left += 1;
      return Response.json({ ok: true });
    }) as typeof fetch);
    for (const method of ["conversations.history", "users.list", "constructor"])
      await expect(slack(method as SlackMethod, {}, {})).rejects.toThrow("isn't on the list");
    expect(left).toBe(0);
  });

  it("#4187: each call ends in time, and leaves no timer that would keep a room awake", async () => {
    vi.useFakeTimers();
    let answers = true;
    const send = (async (_: string, { signal }: RequestInit) => {
      if (answers) return Response.json({ ok: true, id: "1" });
      return new Promise((_resolve, reject) =>
        signal!.addEventListener("abort", () => reject(new Error("over"))),
      );
    }) as typeof fetch;
    const calls = {
      [SLACK_TIMEOUT_MS]: () => createSlack(send)("files.info", {}, {}),
      1_200: () => createSlack(send)("files.info", {}, { timeoutMs: 1_200 }),
      [DISCORD_TIMEOUT_MS + 1]: () => createDiscord(send)("me", {}),
    };
    try {
      for (const [most, call] of Object.entries(calls)) {
        answers = true;
        expect(await call()).toMatchObject({ ok: true });
        expect(vi.getTimerCount()).toBe(0);
        answers = false;
        const late = call();
        await vi.advanceTimersByTimeAsync(Number(most));
        expect(await late).toEqual({ ok: null });
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4187: a bot's words can't address anyone or hide an address", () => {
    expect(toSlackText("<@U1> <!here> a & b")).toBe("&lt;@U1&gt; &lt;!here&gt; a &amp; b");
    expect(toSlackText("[x](javascript:alert)")).toBe("[x](javascript:alert)");
    expect(toSlackText("[x](https://example.com/a|b)")).not.toContain("|b>");
  });

  it("#4187: Markdown becomes Slack's own formatting, and code stays as it is", () => {
    expect(toSlackText("# Plan\n- **one**\n- *two* and ~~three~~")).toBe(
      "*Plan*\n• *one*\n• _two_ and ~three~",
    );
    expect(toSlackText("`**a**` and\n```ts\nconst a = b ** c;\n```")).toBe(
      "`**a**` and\n```\nconst a = b ** c;\n```",
    );
    expect(toSlackText("2 * 3 * 4 and snake_case_name")).toBe("2 * 3 * 4 and snake_case_name");
  });
});

describe("a long text", () => {
  it.each([
    ["brackets", "[".repeat(11_500)],
    ["links without an end", "[a](https://x".repeat(900)],
    ["a heading and spaces", `# a${" ".repeat(11_000)}b`],
    ["a heading and its marks", `# a${"#".repeat(11_000)}b`],
    ["spaces alone", `# ${" ".repeat(11_000)}`],
    ["bold without an end", "**a ".repeat(2_900)],
    ["struck words without an end", "~~a ".repeat(2_900)],
    ["stars", "*".repeat(11_500)],
  ])("#4187: is formatted at once: %s", (_, text) => {
    // It took 250 to 750 ms. The best of a few tries says how long it takes, not how busy the
    // computer is.
    const took = Array.from({ length: 5 }, () => {
      const began = performance.now();
      toSlackText(text);
      return performance.now() - began;
    });
    expect(Math.min(...took)).toBeLessThan(100);
  });

  it("#4187: keeps the words of a heading", () => {
    expect(toSlackText("## The **big** plan ##  ")).toBe("*The big plan*");
    expect(toSlackText("# C#")).toBe("*C#*");
    expect(toSlackText("[a [b] c](https://example.com)")).toContain("https://example.com");
  });
});

describe("what the service keeps", () => {
  it("#4187: no text, name, token or answer address is in the store, a log or an error", async () => {
    const canary = "canary-7f3a";
    const engine = await world.engine();
    const linkId = await world.link(engine);
    await world.post(
      world.event(
        world.direct(`${canary}-text`, {
          subtype: "file_share",
          files: [{ id: "F1", name: `${canary}.pdf`, mimetype: "application/pdf", size: 5 }],
        }),
      ),
    );
    const { threadId } = await engine.seen("event");
    for (const turn of [
      { drop: true } as const,
      { answer: { ok: false, error: `${canary}-error` } },
    ]) {
      world.slack.next("chat.postMessage", turn);
      const answer = await engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId,
        at: world.now(),
        what: { as: "post", text: `${canary}-answer` },
      });
      expect(JSON.stringify(answer)).not.toContain(canary);
    }
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: `${canary}-trigger`,
        response_url: `https://hooks.slack.com/actions/${canary}`,
        channel: { id: "C0", name: canary },
        message: { user: ANA, text: canary, ts: "1700000009.000200" },
      }),
    );
    await world.host.settled();
    const kept = world.host.everything();
    expect(kept).toContain("link-1");
    for (const secret of [canary, `xoxb-${TEAM}`, "slack-code", "Team"]) {
      expect(kept).not.toContain(secret);
      expect(world.lines.join("\n")).not.toContain(secret);
    }
  });
});
