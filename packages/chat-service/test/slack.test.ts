import { CHAT_GOT_MS, chatLength, type ChatDelivery } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_OPEN_DELIVERIES } from "../src/engine-room.ts";
import { EVENTS_A_DAY, EVENTS_A_MINUTE } from "../src/installation-room.ts";
import { createDiscord, DISCORD_TIMEOUT_MS } from "../src/discord.ts";
import { createSlack, SLACK_TIMEOUT_MS, toSlackText, type SlackMethod } from "../src/slack.ts";
import { DAY, KEEP_MS, MINUTE } from "../src/room.ts";
import { FAILED, LINES } from "../src/words.ts";
import { HIDING } from "./links.ts";
import { BOT, engineKey, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, FACE, ORIGIN, TEAM, TEAM_NAME, type World } from "./world.ts";

const HOUR = 60 * MINUTE;
let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(() => world.close());
const later = async (ms: number) => {
  world.pass(ms);
  await world.host.tick();
  await world.host.settled();
};

/** "Open Clawtrate", under a line that says a bot waits there. */
const OPENS = [
  {
    blocks: [
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "open",
            url: `${ORIGIN}/open`,
            text: { type: "plain_text", text: "Open Clawtrate" },
          },
        ],
      },
    ],
  },
];
const texts = (method: string) => world.slack.of(method).map((call) => call.body.text);

async function linkChannel(engine: StandInEngine) {
  const { request } = await world.signIn(engine);
  await world.post(world.event(world.mention("here")));
  await engine.seen("place", (one) => one.request === request);
  const linkId = "link-channel";
  const link = { kind: "link", linkId, request, placeId: "C0GENERAL", face: FACE };
  expect(await engine.call(link)).toMatchObject({ ok: true });
  await world.host.settled();
  return linkId;
}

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
      direct: true,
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

  it("#5895: Slack takes only the app's leading mentions from a question and keeps all of a quoted message", async () => {
    const engine = await world.engine();
    await linkChannel(engine);
    await world.link(engine);
    const words = `<@U0SAM> is on call. Ask <@${BOT}>?`;
    const addressed = `  <@${BOT}|Clawtrate><@${BOT}>  ${words}`;
    await world.post(world.event(world.mention(addressed)));
    await world.host.settled();
    await world.post(world.event(world.direct(words)));
    await world.host.settled();
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: "https://hooks.slack.com/actions/T0/1/abc",
        channel: { id: "C0GENERAL" },
        message: { user: "U0OTHER", text: addressed, ts: world.stamp() },
      }),
    );
    await world.host.settled();
    expect(engine.deliveries).toMatchObject([
      { kind: "message", text: words },
      { kind: "message", text: words },
      { kind: "ask", text: addressed, own: false },
    ]);
  });

  it("#5895: a bare mention gets one private prompt unless the person attached a file to pass on", async () => {
    const engine = await world.engine();
    await linkChannel(engine);
    await world.link(engine);
    const prompt = "Write your question after @Clawtrate.";
    const bare = ` <@${BOT}> <@${BOT}|Clawtrate>  `;
    const file = { id: "F0IN", user: ANA, name: "notes.txt", size: 5 };
    const direct = world.direct(bare, { attachments: [{ files: [file] }] });
    const channel = world.mention(bare, { files: [{ ...file, user: "U0OTHER" }] });
    const before = texts("chat.postEphemeral").length;
    for (const message of [direct, channel]) {
      const sent = world.event(message);
      await world.post(sent);
      await world.post(sent);
    }
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([prompt]);
    expect(texts("chat.postEphemeral").slice(before)).toEqual([prompt]);
    expect(world.slack.of("chat.postEphemeral").at(-1)!.body).toMatchObject({
      channel: channel.channel,
      user: ANA,
    });
    expect(world.slack.of("agents.sessions.setStatus")).toEqual([]);
    expect(engine.deliveries).toEqual([]);
    await world.post(world.event(world.direct(bare, { files: [file] })));
    expect(await engine.seen("event")).toMatchObject({
      kind: "message",
      files: [{ id: file.id, name: file.name }],
    });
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
      attachments: [{ blocks: [{ elements: [{ url: `${ORIGIN}/open/slack` }] }] }],
    });
    world.pass(61 * 60_000);
    await world.post(world.event(world.mention("let me in", {}, "U0OTHER")));
    await world.host.settled();
    expect(world.slack.of("chat.postEphemeral")).toHaveLength(2);
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: in a channel without a bot, someone with one of their own always reads what is missing, with a way there", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const mention = world.mention("hello?");
    const sent = world.event(mention);
    for (const one of [sent, sent, world.event(world.mention("hello?"))]) await world.post(one);
    await world.post(world.event(world.mention("here?", { thread_ts: "1700000001.000100" })));
    await world.host.settled();
    const lines = world.slack.of("chat.postEphemeral").map(({ body }) => body);
    expect(lines).toHaveLength(3);
    for (const body of lines) {
      expect(body).toMatchObject({
        user: ANA,
        text: "No bot of yours is linked in this channel.",
      });
      const [button, ...more] = (body.attachments as { blocks: { elements: object[] }[] }[])[0]!
        .blocks[0]!.elements;
      expect(more).toEqual([]);
      expect(button).toEqual({
        type: "button",
        action_id: "open",
        url: `${ORIGIN}/open/slack`,
        text: { type: "plain_text", text: LINES.openClawtrate() },
      });
    }
    expect(lines.map((body) => body.thread_ts)).toEqual([
      undefined,
      undefined,
      "1700000001.000100",
    ]);
    expect(engine.deliveries).toEqual([]);
    // Slack says that such a button was pressed, too. Nothing comes of it.
    world.slack.calls.length = 0;
    const pressed = {
      type: "block_actions",
      channel: { id: "C0GENERAL" },
      response_url: "https://hooks.slack.com/actions/T0/2/press",
      actions: [{ action_id: "open", action_ts: world.stamp() }],
    };
    expect((await world.post(world.slackAction(pressed))).status).toBe(200);
    await world.host.settled();
    expect(world.slack.calls).toEqual([]);
  });

  it("#4187: while someone links their first bot, each direct message is told to go back", async () => {
    const engine = await world.engine();
    await world.signIn(engine);
    for (let i = 0; i < 2; i += 1) await world.post(world.event(world.direct("hello?")));
    await world.host.settled();
    expect(world.slack.of("chat.postMessage").map(({ body }) => body.text)).toEqual([
      LINES.linking(),
      LINES.linking(),
    ]);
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

  it("#9164: the engine is told which direct messages were written in no thread", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const first = world.direct("What is 17 times 3?");
    await world.post(world.event(first));
    await world.post(world.event(world.direct("Are you sure?", { thread_ts: first.ts })));
    await world.post(world.event(world.direct("And that times two?")));
    await world.host.settled();
    expect(engine.deliveries.map((one) => ("follows" in one ? one.follows : null))).toEqual([
      true,
      null,
      true,
    ]);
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

  it("#9162: Stop is answered with 'Stopped.' in its thread, once, to the one who pressed it", async () => {
    const got = ({ kind }: ChatDelivery) => (kind === "stop" ? "refused" : "running");
    const engine = await world.engine({ got });
    await world.link(engine);
    const asked = world.direct("a long story");
    await world.post(world.event(asked));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([]);
    const { channel, ts: thread_ts } = asked;
    const stop = { type: "agent_session_stopped", channel, thread_ts };
    await world.post(world.event({ ...stop, user: "U0OTHER" }));
    const pressed = world.event({ ...stop, user: ANA });
    // Slack sends an event again when it isn't sure that it arrived.
    await world.post(pressed);
    await world.post(pressed);
    await world.host.settled();
    expect(world.slack.of("chat.postMessage").map(({ body }) => body)).toMatchObject([
      { channel, thread_ts, text: "Stopped.", username: "Otto" },
    ]);
  });

  it("#9162: a Stop that ended nothing is answered with nothing, and one that got nowhere says so", async () => {
    const own = engineKey();
    const got = ({ eventId, kind }: ChatDelivery) =>
      eventId.startsWith("open-") ? null : kind === "stop" ? "duplicate" : "running";
    const engine = await world.engine({ got }, own);
    await world.link(engine);
    const asked = world.direct("a long story");
    await world.post(world.event(asked));
    const question = await engine.seen("event");
    const { channel, ts: thread_ts } = asked;
    const stops = async () => {
      await world.post(
        world.event({ type: "agent_session_stopped", channel, thread_ts, user: ANA }),
      );
      await world.host.settled();
    };
    await stops();
    expect(texts("chat.postMessage")).toEqual([]);
    // As many as the engine may leave without a word at once.
    for (let i = 0; i < MAX_OPEN_DELIVERIES; i += 1)
      void world.host
        .engine(own.id)
        .deliver({ ...question, eventId: `open-${i}`, threadId: `open-${i}` } as ChatDelivery)
        .catch(() => {});
    await vi.waitFor(() => expect(engine.deliveries).toHaveLength(2 + MAX_OPEN_DELIVERIES));
    await stops();
    expect(engine.deliveries).toHaveLength(2 + MAX_OPEN_DELIVERIES);
    expect(texts("chat.postMessage")).toEqual(["Stop didn't get through. Press it again."]);
  });

  it("#9168: 'Ask my bot' asks what the bot should do with the message, and runs once they said it", async () => {
    const engine = await world.engine();
    await world.link(engine);
    world.slack.windows.open = true;
    const response = "https://hooks.slack.com/actions/T0/1/abc";
    const choose = (trigger: string, text: string) =>
      world.post(
        world.slackAction({
          type: "message_action",
          callback_id: "ask",
          trigger_id: trigger,
          response_url: response,
          channel: { id: "C0NEVERADDED" },
          message: { user: "U0OTHER", text, ts: "1700000009.000200" },
        }),
      );
    await choose("trigger-1", "ship it on Friday");
    await world.host.settled();
    expect(engine.deliveries).toEqual([]);
    const [opened] = world.slack.of("views.open").map(({ body }) => body);
    expect(opened).toMatchObject({
      trigger_id: "trigger-1",
      view: {
        callback_id: "ask",
        blocks: [{ optional: true, label: { text: "What should Otto do with this message?" } }],
      },
    });
    // Nothing of the message is kept here while they write.
    expect(world.host.everything()).not.toContain("ship it on Friday");
    expect(texts("respond")).toEqual([]);

    world.pass(3 * MINUTE);
    const { view } = opened as { view: object };
    const values = { ask: { ask: { type: "plain_text_input", value: " Write a polite no. " } } };
    const submit = (user: string) =>
      world.post(
        world.slackAction({
          ...{ type: "view_submission", user: { id: user } },
          view: { ...view, id: "V1", state: { values } },
        }),
      );
    // An empty answer closes the window.
    expect(await (await submit(ANA)).text()).toBe("");
    expect(await engine.seen("event")).toMatchObject({
      ...{ kind: "ask", own: false, text: "ship it on Friday", question: "Write a polite no." },
      ...{ threadId: "1700000009.000200", audience: "private", reply: { token: response } },
    });
    await submit(ANA);
    await world.host.settled();
    expect(new Set(engine.deliveries.map(({ eventId }) => eventId)).size).toBe(1);
    expect(texts("respond")).toEqual([LINES.working("Otto")]);

    // One too long for Slack to hold meanwhile is asked as it is.
    await choose("trigger-2", "long ".repeat(700));
    expect(
      await engine.seen("event", ({ eventId }) => eventId !== engine.deliveries[0]!.eventId),
    ).toMatchObject({ kind: "ask", question: "" });
    expect(world.slack.of("views.open")).toHaveLength(1);
  });

  it("#9168: a window that can't be asked from any more says why, and keeps what was written in it", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    world.slack.windows.open = true;
    const choose = async (trigger: string) => {
      await world.post(
        world.slackAction({
          ...{ type: "message_action", callback_id: "ask", trigger_id: trigger },
          response_url: "https://hooks.slack.com/actions/T0/1/abc",
          channel: { id: "C0NEVERADDED" },
          message: { user: ANA, text: "ship it on Friday", ts: "1700000009.000200" },
        }),
      );
      await world.host.settled();
      const { view } = world.slack.of("views.open").at(-1)!.body as { view: object };
      return async () => {
        const window = { ...view, state: {} };
        const sent = { type: "view_submission", user: { id: ANA }, view: window };
        return (await world.post(world.slackAction(sent))).text();
      };
    };
    const wrong = (ask: string) => JSON.stringify({ response_action: "errors", errors: { ask } });
    const late = await choose("trigger-1");
    world.pass(29 * MINUTE - 1);
    const soonEnough = await choose("trigger-2");
    world.pass(1);
    expect(await late()).toBe(wrong(LINES.askLate()));
    expect(engine.deliveries).toEqual([]);
    expect(await soonEnough()).toBe("");
    await engine.seen("event");

    const moved = await choose("trigger-3");
    const named = { kind: "face", linkId, face: { name: "Maple", picture: null } };
    expect(await engine.call(named)).toMatchObject({ ok: true });
    expect(await moved()).toBe(wrong(LINES.askChanged()));
    const unlinked = await choose("trigger-4");
    await engine.call({ kind: "end", linkId });
    expect(await unlinked()).toBe(wrong(LINES.askChanged()));
    expect(new Set(engine.deliveries.map(({ eventId }) => eventId)).size).toBe(1);

    // With no word from Slack nobody knows whether a window opened.
    await world.link(engine, { linkId: "link-2" });
    world.slack.calls.length = 0;
    world.slack.next("views.open", { drop: true });
    await choose("trigger-5");
    expect(texts("respond")).toEqual([LINES.askUnsure()]);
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

  it("#4187: says that something was sent in the person's own direct messages only when it was", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const ask = (trigger: string, channel: string, author: string) =>
      world.post(
        world.slackAction({
          type: "message_action",
          callback_id: "ask",
          trigger_id: trigger,
          response_url: "https://hooks.slack.com/actions/T0/1/abc",
          channel: { id: channel },
          message: { user: author, text: "ship it on Friday", ts: "1700000009.000200" },
        }),
      );
    let had = 0;
    const said = async () => {
      had += 1;
      await vi.waitFor(() => expect(engine.deliveries).toHaveLength(had));
      return (engine.deliveries.at(-1) as { direct?: true }).direct;
    };
    // Before a message to the app itself, nothing says which conversation is theirs.
    await ask("trigger-1", "D0ANA", ANA);
    expect(await said()).toBeUndefined();
    const first = world.direct("What's next?");
    await world.post(world.event(first));
    expect(await said()).toBe(true);
    // A reply in its thread.
    await world.post(world.event({ ...world.direct("And then?"), thread_ts: first.ts }));
    expect(await said()).toBe(true);
    let trigger = 1;
    for (const author of [ANA, "U0OTHER"])
      for (const [channel, direct] of [
        ["C0NEVERADDED", undefined],
        ["D0COLLEAGUE", undefined],
        ["D0ANA", true],
      ] as const) {
        await ask(`trigger-${++trigger}`, channel, author);
        expect(await said(), `${author} in ${channel}`).toBe(direct);
      }
  });

  it("#5895: Ask points to a linked channel when only the person's other channel is linked", async () => {
    const engine = await world.engine();
    const channel = await linkChannel(engine);
    const direct = await world.link(engine);
    const ask = async (id = "C0ELSE", user = ANA) => {
      await world.post(
        world.slackAction(
          {
            type: "message_action",
            callback_id: "ask",
            trigger_id: world.stamp(),
            response_url: "https://hooks.slack.com/actions/T0/1/abc",
            channel: { id },
            message: { user: ANA, text: "this", ts: world.stamp() },
          },
          user,
        ),
      );
      await world.host.settled();
    };
    await ask();
    expect(engine.deliveries.map((one) => one.linkId)).toEqual([direct]);
    await engine.call({ kind: "end", linkId: direct });
    await world.host.settled();
    const kept = world.host.inRooms();
    await ask();
    expect(world.slack.of("respond").at(-1)!.body).toMatchObject({
      response_type: "ephemeral",
      text: "No bot of yours is linked in this channel. Ask in one you linked.",
      attachments: [{ blocks: [{ elements: [{ url: `${ORIGIN}/open/slack` }] }] }],
    });
    await ask("C0ELSE", "U0OTHER");
    expect(texts("respond").at(-1)).toBe(LINES.askNotLinked());
    expect(world.host.inRooms()).toBe(kept);
    await ask("C0GENERAL");
    expect(engine.deliveries.map((one) => one.linkId)).toEqual([direct, channel]);
    await engine.call({ kind: "end", linkId: channel });
    await ask();
    expect(texts("respond").at(-1)).toBe(LINES.askNotLinked());
    expect(engine.deliveries).toHaveLength(2);
  });

  it("#4187: 'Ask' by someone with no bot is answered each time, a few times a minute, and nothing is kept", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const kept = world.host.inRooms();
    let asked = 0;
    const ask = async (times: number, user = "U0OTHER") => {
      for (let i = 0; i < times; i += 1)
        await world.post(
          world.slackAction(
            {
              type: "message_action",
              callback_id: "ask",
              trigger_id: `trigger-${(asked += 1)}`,
              response_url: "https://hooks.slack.com/actions/T0/1/abc",
              channel: { id: "C0ELSE" },
              message: { user: ANA, text: "this", ts: world.stamp() },
            },
            user,
          ),
        );
      await world.host.settled();
      return world.slack.of("respond").length;
    };
    expect(await ask(3)).toBe(3);
    expect(world.slack.calls.at(-1)).toMatchObject({
      method: "respond",
      body: {
        text: LINES.askNotLinked(),
        response_type: "ephemeral",
        replace_original: false,
        attachments: [{ blocks: [{ elements: [{ url: `${ORIGIN}/open/slack` }] }] }],
      },
    });
    expect(await ask(10)).toBe(5);
    expect(await ask(1, "U0BEN")).toBe(6);
    for (let minute = 1; minute < EVENTS_A_DAY / 5; minute += 1) {
      world.pass(60_000);
      await ask(5);
    }
    expect(await ask(0)).toBe(EVENTS_A_DAY + 1);
    world.pass(60_000);
    expect(await ask(5)).toBe(EVENTS_A_DAY + 1);
    expect(new Set(texts("respond"))).toEqual(new Set([LINES.askNotLinked()]));
    expect(world.host.inRooms()).toBe(kept);
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: 'Ask' by someone who is linking their first bot tells them to go back", async () => {
    await world.signIn(await world.engine());
    const ask = {
      type: "message_action",
      callback_id: "ask",
      trigger_id: "trigger-1",
      response_url: "https://hooks.slack.com/actions/T0/1/abc",
      channel: { id: "C0ELSE" },
      message: { user: ANA, text: "this", ts: world.stamp() },
    };
    await world.post(world.slackAction(ask));
    await world.host.settled();
    expect(texts("respond")).toEqual([LINES.linking()]);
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
    expect(world.slack.of("respond").at(-1)!.body.attachments).toEqual(OPENS);
    world.pass(30 * 60_000);
    expect(await send(reply, post)).toMatchObject(late);
    expect(world.host.everything()).not.toContain("hooks.slack.com");
  });

  it("#4187: an 'Ask' whose engine stopped is ended at its own address, and nowhere else", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: "https://hooks.slack.com/actions/T0/1/abc",
        channel: { id: "C0ELSE" },
        message: { user: ANA, text: "this", ts: "1700000009.000200" },
      }),
    );
    const { eventId, threadId } = await engine.seen("event");
    await world.host.settled();
    const ends = (alone: string) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId,
        at: world.now(),
        what: { as: "status", status: "restarted", alone },
      });
    const posts = () => [...texts("chat.postMessage"), ...texts("chat.postEphemeral")];
    const before = posts();
    expect(await ends("another")).toMatchObject({ value: { outcome: "failed", why: "too-late" } });
    expect(await ends(eventId)).toMatchObject({ value: { outcome: "posted" } });
    expect(texts("respond").at(-1)).toBe(LINES.restarted("Otto"));
    expect(posts()).toEqual(before);
  });

  it("#4187: a run that failed is said where its person asked, once, with what they can do", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const message = world.direct("What's the plan?");
    await world.post(world.event(message));
    await engine.seen("event");
    await world.host.settled();
    const sendId = world.sendId();
    const ends = (what: object, more: object = {}) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId: "link-1",
        threadId: message.ts,
        at: world.now(),
        what: { as: "status", status: "failed", ...what },
        ...more,
      });
    const until = Math.floor(world.now() / 1000) * 1000 + 2 * HOUR;
    const limit = { why: "limit", until };
    for (const _ of ["once", "again under its id"])
      expect(await ends(limit, { sendId })).toMatchObject({ value: { outcome: "posted" } });
    const said = world.slack.of("chat.postMessage").map(({ body }) => body);
    expect(said).toMatchObject([
      {
        channel: "D0ANA",
        thread_ts: message.ts,
        username: "Otto",
        text: `Otto couldn't answer because of a usage limit. It resets <!date^${until / 1000}^{date_short_pretty} at {time}|in about 2 hours>. Ask again after that.`,
      },
    ]);
    expect(world.slack.of("agents.sessions.setStatus").at(-1)!.body).toMatchObject({
      thread_ts: message.ts,
      status: "active",
    });
    for (const [what, line] of [
      [{ why: "limit" }, "Otto couldn't answer because of a usage limit. Ask again later."],
      [{ why: "limit", until: world.now() - 1 }, FAILED.limit("Otto")],
      [{ why: "again" }, "Otto couldn't answer this. Ask again."],
      [{ why: "canary" }, "Otto couldn't answer this. Ask again."],
      [{ why: "constructor" }, "Otto couldn't answer this. Ask again."],
      [
        { why: "signed-out" },
        "Otto couldn't answer because it's signed out. Sign in again in Clawtrate, then ask again.",
      ],
      [
        { why: "model" },
        "Otto couldn't answer because its model isn't available. Choose another one in Clawtrate, then ask again.",
      ],
      [{ why: "look" }, "Otto couldn't answer this. You can see why in Clawtrate."],
      [{ why: "kept" }, "Otto's whole answer is in Clawtrate."],
      [
        { why: "changed" },
        "This stopped because the bot's settings here changed in Clawtrate. Ask again.",
      ],
    ] as const) {
      await ends(what);
      expect(texts("chat.postMessage").at(-1)).toBe(line);
    }
  });

  it.each([
    [20 * MINUTE, "in about 20 minutes"],
    [MINUTE / 2, "in about 1 minute"],
    [26 * HOUR, "in about 26 hours"],
    [5 * DAY, "in about 5 days"],
  ])("#4187: where Slack can't show a time, it says how long (%d)", async (ms, span) => {
    const engine = await world.engine();
    await world.link(engine);
    await engine.call({
      kind: "send",
      sendId: world.sendId(),
      linkId: "link-1",
      threadId: world.stamp(),
      at: world.now(),
      what: { as: "status", status: "failed", why: "limit", until: world.now() + ms },
    });
    expect(texts("chat.postMessage").at(-1)).toContain(`|${span}>`);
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

  /** What an installation still has to tell an engine's room of a link that is over. */
  const untold = () =>
    world.host
      .inRooms()
      .split("\n")
      .filter((row) => row.includes('"gone:'));
  const removes = async () => {
    await world.post(world.event({ type: "app_uninstalled" }));
    await world.host.settled();
  };

  it("#6381: an engine hears that its link ended, also when the first word of that was lost and there is another link since", async () => {
    const own = engineKey();
    const linkId = await world.link(await world.engine({}, own));
    world.host.lost.add("ended");
    await removes();
    expect(untold()).toHaveLength(1);
    expect(untold().join()).not.toMatch(new RegExp(`${ANA}|D0ANA|Otto`));
    await world.restart();
    const engine = await world.engine({}, own);
    await world.link(engine, { linkId: "link-2" });
    world.pass(MINUTE);
    await world.host.tick();
    await world.host.settled();
    expect(untold()).toEqual([]);
    await engine.closed;
    const { ready } = await world.engine({}, own);
    expect(ready).toMatchObject({ links: ["link-2"], ended: [{ linkId, why: "app-removed" }] });
  });

  it("#6381: Slack's late word that the app was removed ends what was linked before that, and nothing since", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    const { request, finished } = await world.signIn(engine);
    engine.socket.close();
    await engine.closed;
    await world.post(world.event(world.direct("Is the light on?")));
    await world.host.settled();
    expect(world.waiting()).toHaveLength(1);
    world.pass(2_000);
    const event_time = Math.floor(world.now() / 1000);
    world.pass(2_000);
    const other = await world.engine();
    await world.link(other, { user: "U0BEN", linkId: "link-2" });
    await world.post(world.event({ type: "app_uninstalled" }, { event_time }));
    await world.host.settled();
    const again = await world.engine({}, own);
    expect(again.ready).toMatchObject({ links: [], ended: [{ linkId, why: "app-removed" }] });
    expect(again.deliveries).toEqual([]);
    // What Ana signed in for before that is over too.
    const { placeId } = finished.places[0]!.place;
    const late = { kind: "link", linkId: "link-3", request, placeId, face: FACE };
    expect(await again.call(late)).toMatchObject({ ok: false });
    await world.post(world.event(world.direct("And mine?", {}, "U0BEN")));
    expect(await other.seen("event")).toMatchObject({ linkId: "link-2", text: "And mine?" });
    expect(world.slack.of("auth.revoke")).toEqual([]);
  });

  it("#6381: an engine that heard it hears it once, though the answer to that was lost", async () => {
    const engine = await world.engine();
    await world.link(engine);
    world.host.unanswered.add("ended");
    await removes();
    expect(await engine.seen("event")).toMatchObject({ kind: "removed", why: "app-removed" });
    expect(untold()).toHaveLength(1);
    world.host.unanswered.clear();
    world.pass(MINUTE);
    await world.host.tick();
    await world.host.settled();
    expect(untold()).toEqual([]);
    // Its connection stays.
    expect(await engine.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#6381: an engine's room that is never there is told for a day, ever more rarely", async () => {
    await world.link(await world.engine());
    world.host.lost.add("ended");
    await removes();
    const tries = () => (JSON.parse(JSON.parse(untold()[0]!).value) as { tries: number }).tries;
    for (const [minutes, times] of [
      [1, 2],
      [1, 2],
      [1, 3],
      [2, 3],
      [1, 4],
    ] as const) {
      world.pass(minutes * MINUTE);
      await world.host.tick();
      await world.host.settled();
      expect(tries()).toBe(times);
    }
    world.pass(KEEP_MS);
    await world.host.tick();
    await world.host.settled();
    expect(untold()).toEqual([]);
  });
});

describe("a visible sign", () => {
  it("#4187: a message to an engine that is away has its sign at once, and is said not to run after two minutes", async () => {
    const engine = await world.engine();
    await world.link(engine);
    engine.socket.close();
    await engine.closed;
    const began = performance.now();
    await world.post(world.event(world.direct("anyone there?")));
    await world.host.settled();
    const signs = () => world.slack.of("agents.sessions.setStatus").map(({ body }) => body.status);
    expect(signs()).toEqual(["processing"]);
    expect(world.slack.calls.at(-1)!.at - began).toBeLessThan(2_500);
    expect(texts("chat.postMessage")).toEqual([]);
    await later(2 * MINUTE);
    expect(texts("chat.postMessage")).toEqual([LINES.unreachable("Otto")]);
    expect(signs()).toEqual(["processing", "active"]);
  });

  it("#4187: a message too long for a bot is told so, and doesn't reach it", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await world.post(world.event(world.direct("€".repeat(3_000))));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([
      "This is too long for Otto. Send it shorter or in parts.",
    ]);
    expect(engine.deliveries).toEqual([]);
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
    const [sign] = world.slack.of("agents.sessions.setStatus");
    expect(sign!.at - began).toBeLessThan(2_500);
    await later(2 * MINUTE + CHAT_GOT_MS);
    expect(texts("chat.postMessage")).toEqual([LINES.unreachable("Otto")]);
    // The working line was there meanwhile, and is gone.
    expect(world.slack.of("agents.sessions.setStatus").map((call) => call.body.status)).toEqual([
      "processing",
      "active",
    ]);
    engine.send({ t: "got", linkId, eventId, result: "running" });
    expect(await engine.seen("late")).toMatchObject({ linkId, eventId });
  });

  it("#5721: an engine cut off in the middle is handed the message again, and only once more", async () => {
    const own = engineKey();
    const engine = await world.engine({ got: () => null }, own);
    await world.link(engine);
    const message = world.event(world.direct("are you still there?"));
    await world.post(message);
    await engine.seen("event");
    engine.socket.terminate();
    await engine.closed;
    const again = await world.engine({}, own);
    await world.host.settled();
    await world.post(message);
    await world.post(world.event(world.direct("and now?")));
    await world.host.settled();
    expect(again.deliveries).toMatchObject([
      { text: "are you still there?" },
      { text: "and now?" },
    ]);
    expect(texts("chat.postMessage")).toEqual([]);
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

  const disabled = { answer: { ok: false, error: "feature_disabled" } };
  const deleted = () => world.slack.of("chat.delete").map(({ body }) => body);

  it("#5895: each run in a direct thread clears its own working line when it ends", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    world.slack.next("agents.sessions.setStatus", disabled, disabled);
    const first = world.direct("first");
    for (const message of [first, world.direct("second", { thread_ts: first.ts })]) {
      await world.post(world.event(message));
      await world.host.settled();
    }
    expect(texts("chat.postMessage")).toEqual([LINES.working("Otto"), LINES.working("Otto")]);
    const lines = world.slack.of("chat.postMessage").map(({ answer }) => ({
      channel: answer!.channel,
      ts: answer!.ts,
    }));
    expect(deleted()).toEqual([]);
    for (const [index, delivery] of engine.deliveries.entries()) {
      await engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId: first.ts,
        eventId: delivery.eventId,
        at: world.now(),
        what: { as: "status", status: "done" },
      });
      expect(deleted()).toEqual(lines.slice(0, index + 1));
    }
    expect(world.host.inRooms()).not.toContain("waiting:");
  });

  it("#8589: where Slack doesn't take the working line, a second question keeps its own once the first is answered", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    world.slack.next("agents.sessions.setStatus", ...Array.from({ length: 5 }, () => disabled));
    const first = world.direct("first");
    for (const message of [first, world.direct("second", { thread_ts: first.ts })]) {
      await world.post(world.event(message));
      await world.host.settled();
    }
    const says = (status: "done" | "working", eventId?: string) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId,
        threadId: first.ts,
        ...(eventId !== undefined && { eventId }),
        at: world.now(),
        what: { as: "status", status },
      });
    const [one, two] = engine.deliveries.map(({ eventId }) => eventId);
    await says("done", one);
    await says("working");
    expect(deleted()).toHaveLength(1);
    await says("done", two);
    expect(deleted()).toHaveLength(2);
  });

  it("#5895: deleting a held question before ten seconds clears only its own working line", async () => {
    const engine = await world.engine();
    await world.link(engine);
    engine.socket.close();
    await engine.closed;
    world.slack.next("agents.sessions.setStatus", disabled, disabled);
    const first = world.direct("first");
    const second = world.direct("second", { thread_ts: first.ts });
    for (const message of [first, second]) {
      await world.post(world.event(message));
      await world.host.settled();
    }
    const [one, two] = world.slack.of("chat.postMessage");
    const remove = async (deleted_ts: string) => {
      await world.post(
        world.event({
          type: "message",
          subtype: "message_deleted",
          channel: first.channel,
          deleted_ts,
        }),
      );
      await world.host.settled();
    };
    await remove(first.ts);
    expect(deleted()).toEqual([{ channel: first.channel, ts: one!.answer!.ts }]);
    await remove(second.ts);
    expect(deleted()).toEqual(
      [one, two].map((call) => ({ channel: first.channel, ts: call!.answer!.ts })),
    );
    expect(texts("chat.postMessage")).toHaveLength(2);
  });

  it.each(["a new chat", "Stop"])(
    "#5895: a working line still on its way to Slack goes with %s while the computer is away",
    async (what) => {
      const engine = await world.engine();
      await world.link(engine);
      const leaves = () => (engine.socket.close(), engine.closed);
      if (what === "a new chat") await leaves();
      world.slack.next("agents.sessions.setStatus", disabled);
      const first = world.direct("first");
      const release = world.slack.hold(first.ts);
      await world.post(world.event(first));
      await vi.waitFor(() => expect(texts("chat.postMessage")).toEqual([LINES.working("Otto")]));
      if (what === "Stop") await leaves();
      const { channel, ts: thread_ts } = first;
      await world.post(
        world.event(
          what === "Stop"
            ? { type: "agent_session_stopped", channel, user: ANA, thread_ts }
            : world.direct("new chat", { thread_ts }),
        ),
      );
      // Long enough that it would have looked for the line by now.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(deleted()).toEqual([]);
      release();
      await world.host.settled();
      const line = world.slack.of("chat.postMessage")[0]!.answer!;
      expect(deleted()).toEqual([{ channel, ts: line.ts }]);
      expect(world.host.inRooms()).not.toContain("waiting:");
    },
  );

  it("#5895: a working line still on its way goes before the last unlinking ends the sign-in", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    world.slack.next("agents.sessions.setStatus", disabled);
    const first = world.direct("first");
    const release = world.slack.hold(first.ts);
    await world.post(world.event(first));
    await vi.waitFor(() => expect(texts("chat.postMessage")).toEqual([LINES.working("Otto")]));
    const ended = engine.call({ kind: "end", linkId });
    await vi.waitFor(() => expect(texts("chat.postMessage")).toContain(LINES.unlinked()));
    expect(world.slack.of("auth.revoke")).toEqual([]);
    release();
    await ended;
    await world.host.settled();
    const line = world.slack.of("chat.postMessage")[0]!.answer!;
    expect(deleted()).toEqual([{ channel: first.channel, ts: line.ts }]);
    const last = world.slack.calls.map(({ method }) => method).slice(-2);
    expect(last).toEqual(["chat.delete", "auth.revoke"]);
    expect(world.host.inRooms()).not.toContain("waiting:");
  });

  it("#5895: a whole answer takes only its own question's working line away", async () => {
    const engine = await world.engine();
    const linkId = await world.link(engine);
    world.slack.next("agents.sessions.setStatus", disabled, disabled);
    const first = world.direct("first");
    for (const message of [first, world.direct("second", { thread_ts: first.ts })]) {
      await world.post(world.event(message));
      await world.host.settled();
    }
    const [one, two] = world.slack.of("chat.postMessage").map(({ answer }) => answer!.ts);
    const [asked] = engine.deliveries;
    const says = (text: string, more: object = {}) =>
      engine.call({
        ...{ kind: "send", sendId: world.sendId(), linkId, threadId: first.ts, at: world.now() },
        ...{ eventId: asked!.eventId, what: { as: "post", text }, ...more },
      });
    await says("Part one.");
    await world.host.settled();
    expect(deleted()).toEqual([]);
    // Slack may refuse to take the line away. The answer is there all the same.
    world.slack.next("chat.delete", { answer: { ok: false, error: "cant_delete_message" } });
    expect(await says("Part two.", { last: true })).toMatchObject({ value: { outcome: "posted" } });
    await world.host.settled();
    expect(deleted()).toEqual([{ channel: first.channel, ts: one }]);
    expect(world.host.inRooms()).toContain(String(two));
  });

  it("#5895: a late refusal clears the working line in direct messages", async () => {
    const engine = await world.engine({ got: () => null });
    const linkId = await world.link(engine);
    world.slack.next("agents.sessions.setStatus", disabled);
    await world.post(world.event(world.direct("hello")));
    const { eventId } = await engine.seen("event");
    await vi.waitFor(() => expect(texts("chat.postMessage")).toEqual([LINES.working("Otto")]));
    engine.send({ t: "got", eventId, linkId, result: "refused" });
    await world.host.settled();
    expect(deleted()).toEqual([
      { channel: "D0ANA", ts: world.slack.of("chat.postMessage")[0]!.answer!.ts },
    ]);
    expect(texts("chat.postMessage").at(-1)).toBe(LINES.refused("Otto"));
  });

  it("#5895: the channel working line stays private and gets no delete", async () => {
    const engine = await world.engine();
    const linkId = await linkChannel(engine);
    world.slack.next("agents.sessions.setStatus", disabled);
    await world.post(world.event(world.mention("hello")));
    const { threadId, eventId } = await engine.seen("event");
    await world.host.settled();
    expect(texts("chat.postEphemeral").at(-1)).toBe(LINES.working("Otto"));
    await engine.call({
      kind: "send",
      sendId: world.sendId(),
      linkId,
      threadId,
      eventId,
      at: world.now(),
      what: { as: "status", status: "done" },
    });
    expect(deleted()).toEqual([]);
  });

  it.each([
    ["waiting", LINES.waiting("Otto")],
    ["refused", "Otto can't answer right now. You can see why in Clawtrate."],
    ["full", LINES.busy("Otto")],
  ] as const)("#4187: what the engine says is said there: %s", async (result, line) => {
    const engine = await world.engine({ got: () => result });
    await world.link(engine);
    await world.post(world.event(world.direct("go")));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([line]);
    const { attachments } = world.slack.of("chat.postMessage")[0]!.body;
    expect(attachments).toEqual(result === "waiting" ? OPENS : undefined);
  });

  it("#9256: where only the link is gone, the line says so and nothing of the bot", async () => {
    const engine = await world.engine({ got: () => "gone" });
    await world.link(engine);
    await world.post(world.event(world.direct("go")));
    await world.host.settled();
    expect(texts("chat.postMessage")).toEqual([
      "No bot is linked here anymore. Link one in Clawtrate.",
    ]);
  });

  it("#4187: an answer too long for its card says that, and where to read it", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    await world.post(world.event(world.direct("go")));
    const { threadId } = await engine.seen("event");
    await world.host.settled();
    world.slack.calls.length = 0;
    const say = (sendId: string, why: string) =>
      engine.call({
        ...{ kind: "send", sendId, linkId, threadId, at: world.now() },
        what: { as: "status", status: "waiting", why },
      });
    await say("send-1", "too-long");
    // One this service doesn't know adds nothing.
    await say("send-2", "canary");
    expect(texts("chat.postMessage")).toEqual([
      "Otto's answer is too long to show here. Read it in Clawtrate before you post it.",
      LINES.waiting("Otto"),
    ]);
    for (const { body } of world.slack.of("chat.postMessage"))
      expect(body.attachments).toEqual(OPENS);
  });

  it("#4187: a run that waits in Clawtrate says so with a way there, and works again once it is answered", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const linkId = await world.link(engine);
    await world.post(world.event(world.direct("go")));
    const { threadId } = await engine.seen("event");
    await world.host.settled();
    world.slack.calls.length = 0;
    const say = (sendId: string, status: "waiting" | "working") =>
      engine.call({
        ...{ kind: "send", sendId, linkId, threadId, at: world.now() },
        what: { as: "status", status },
      });
    await say("send-1", "waiting");
    expect(texts("chat.postMessage")).toEqual([LINES.waiting("Otto")]);
    expect(world.slack.of("chat.postMessage")[0]!.body.attachments).toEqual(OPENS);
    await say("send-2", "working");
    expect(world.slack.of("chat.delete")).toHaveLength(1);
    const statuses = world.slack.of("agents.sessions.setStatus").map(({ body }) => body.status);
    expect(statuses).toEqual(["active", "processing"]);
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

  const busy = { status: 429, headers: { "retry-after": "15" } };
  const kept = { what: { as: "status", status: "failed", why: "kept" } };
  const advance = async (ms: number) => {
    world.pass(ms);
    await vi.advanceTimersByTimeAsync(ms);
    await world.host.settled();
  };

  it("#5895: only the whole-answer notice waits for Slack after the first part is posted", async () => {
    const { send, threadId } = await ready();
    await send("first", "Part one.");
    world.slack.next("chat.postMessage", busy, busy, busy);
    await send("second", "Part two.");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await send("last", "", kept)).toMatchObject({
        value: { outcome: "failed", why: "slow-down" },
      });
      expect(world.slack.refused).toHaveLength(2);
      await advance(10_000);
      expect(world.slack.refused).toHaveLength(2);
      await advance(6_000);
      expect(world.slack.refused).toHaveLength(3);
      expect(texts("chat.postMessage")).toEqual(["Part one."]);
      await advance(16_000);
      await advance(MINUTE);
      expect(texts("chat.postMessage")).toEqual([
        "Part one.",
        "Otto's whole answer is in Clawtrate.",
      ]);
      expect(world.slack.of("chat.postMessage").at(-1)!.body).toMatchObject({
        channel: "D0ANA",
        thread_ts: threadId,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("#5895: the whole-answer notice is said once for a question, and not after the rest of its answer", async () => {
    const { send } = await ready();
    const notice = (eventId: string) => ({ ...kept, eventId });
    world.slack.next("chat.postMessage", busy, busy, busy);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await send("first", "", notice("event-1"));
      await send("second", "", notice("event-2"));
      // Sent again in Clawtrate, and refused once more.
      await send("third", "", notice("event-2"));
      await send("rest", "The rest.", { eventId: "event-1", last: true });
      expect(world.slack.refused).toHaveLength(3);
      await advance(16_000);
      await advance(MINUTE);
      expect(texts("chat.postMessage")).toEqual(["The rest.", FAILED.kept("Otto")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["unlink", "a name change", "a picture change", "five minutes"])(
    "#5895: Slack drops the pending whole-answer notice after %s",
    async (change) => {
      const { engine, linkId, send } = await ready();
      await world.link(await world.engine(), { user: "U0BEN", linkId: "link-2" });
      world.slack.next("chat.postMessage", busy);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await send("last", "", kept);
        if (change === "unlink") await engine.call({ kind: "end", linkId });
        else if (change === "five minutes") world.pass(5 * MINUTE);
        else {
          const face = {
            ...FACE,
            ...(change === "a name change" ? { name: "Maple" } : { picture: null }),
          };
          expect(await engine.call({ kind: "face", linkId, face })).toMatchObject({ ok: true });
        }
        await advance(16_000);
        expect(texts("chat.postMessage")).toEqual(change === "unlink" ? [LINES.unlinked()] : []);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("#5895: Slack retries only a timed refusal of the whole-answer notice within five minutes", async () => {
    const { send } = await ready();
    world.slack.next(
      "chat.postMessage",
      { drop: true },
      { status: 500 },
      { status: 429 },
      { status: 429, headers: { "retry-after": "301" } },
      busy,
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      for (const id of ["lost", "unknown", "untimed", "late"]) await send(id, "", kept);
      await send("other", "", { what: { as: "status", status: "failed", why: "again" } });
      await advance(16_000);
      await advance(6 * MINUTE);
      expect(world.slack.refused).toHaveLength(4);
      expect(texts("chat.postMessage")).toEqual([FAILED.kept("Otto")]);
    } finally {
      vi.useRealTimers();
    }
  });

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
    // The one post is the line about the unlink.
    expect(world.slack.of("chat.postMessage").map(({ body }) => body.text)).toEqual([
      LINES.unlinked(),
    ]);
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
  const hourLater = async () => {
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
      await hourLater();
      expect(world.host.everything()).not.toContain("sign-in");
      expect(world.host.everything()).toContain('"key":"tell:');
      expect(engine.frames.filter(({ t }) => t === word)).toEqual([]);
      world.host.lost.clear();
      await hourLater();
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
    await hourLater();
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
    for (const method of ["conversations.list", "users.list", "constructor"])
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

  it("#4187: an address on its own can be pressed, and nothing else becomes one", () => {
    const cases = {
      "See https://example.com/a?b=1&c=2.": "See <https://example.com/a?b=1&amp;c=2>.",
      "(https://example.com/a_(b)), [http://example.com]":
        "(<https://example.com/a_(b)>), [<http://example.com>]",
      '**https://example.com** _https://example.com/_ "https://example.com"':
        '*<https://example.com>* _<https://example.com/>_ "<https://example.com>"',
      "<https://example.com> <https://example.com.>":
        "<https://example.com> &lt;<https://example.com>.&gt;",
      "https://example.com/x&amp;": "<https://example.com/x&amp;amp>;",
      "https://example.com/?a& b": "<https://example.com/?a&amp;> b",
      "https://example.com。然后": "<https://example.com>。然后",
      "- https://example.com/*a*": "• <https://example.com/*a>*",
      "`https://example.com` ```\nhttps://example.com\n```":
        "`https://example.com` ```\nhttps://example.com\n```",
      "git+https://example.com https:// https://. ftp://example.com example.com":
        "git+https://example.com https:// https://. ftp://example.com example.com",
      "https://example.com|<!here>": "https://example.com|&lt;!here&gt;",
      "https://example.com<!here>": "<https://example.com>&lt;!here&gt;",
      "<https://example.com|Name>": "&lt;https://example.com|Name&gt;",
      "[https://example.com](https://example.com)": "<https://example.com|https://example.com>",
    };
    for (const [markdown, text] of Object.entries(cases))
      expect(toSlackText(markdown), markdown).toBe(text);
  });

  it("#4187: a link named like another address shows where it really goes", () => {
    const real = "(<https://evil.example/slack.com>)";
    for (const name of [
      "slack.com",
      "https://slack.com/login",
      "Sign in at **slack**.com",
      "slack\u200b.com",
      "ｓｌａｃｋ．ｃｏｍ",
      "docs.evil.example",
    ])
      expect(toSlackText(`[${name}](https://evil.example/slack.com)`), name).toContain(real);
    expect(toSlackText("[slack.com](https://slack.com@evil.example)")).toBe(
      "slack.com (<https://slack.com@evil.example>)",
    );
    for (const [name, url] of [
      ["slack.com", "https://slack.com/help"],
      ["www.slack.com", "https://slack.com"],
      ["slack.com", "https://api.slack.com/methods"],
      ["Slack", "https://evil.example"],
      ["the plan, e.g. today", "https://example.com"],
      ["index.ts", "https://example.com/index.ts"],
      ["उदाहरण.भारत", "https://उदाहरण.भारत/a"],
      ["example\u{3002}com", "https://example.com"],
      ["\u{2714}\u{fe0f} Done", "https://example.com"],
    ])
      expect(toSlackText(`[${name}](${url})`), name).toBe(`<${url}|${name}>`);
  });

  it("#4187: nor does a link that touches code, has an odd address, an odd sign or a number for a name hide where it goes", () => {
    for (const markdown of Object.keys(HIDING)) {
      const text = toSlackText(markdown);
      expect(text, markdown).toContain("evil.example");
      // Only between such signs can another name stand for an address.
      expect(text, markdown).not.toMatch(/<[^<>]*\|/);
    }
    for (const name of ["1.2.3.4", "2001:db8::1"]) {
      expect(toSlackText(`[${name}](https://evil.example)`)).toBe(
        `${name} (<https://evil.example>)`,
      );
      const own = `https://${name.includes(":") ? `[${name}]` : name}/a`;
      expect(toSlackText(`[${name}](${own})`)).toBe(`<${own}|${name}>`);
    }
    for (const name of ["10:30:45", "std::vector", "v1.2.3.4", "1.2.3"])
      expect(toSlackText(`[${name}](https://example.com)`)).toBe(`<https://example.com|${name}>`);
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

  it("#8588: bold and struck words show as such right beside other letters, as in Japanese", () => {
    const cases = {
      "これは**重要**です": "これは\u200b*重要*\u200bです",
      "「**重要**」。": "「\u200b*重要*\u200b」。",
      "**重要**：~~古い~~値段": "*重要*\u200b：\u200b~古い~\u200b値段",
      "un**believ**able": "un\u200b*believ*\u200bable",
      "a **b**, (**c**) and\n**d**": "a *b*, (*c*) and\n*d*",
      "[a](https://b.example)**c**": "<https://b.example|a>*c*",
    };
    for (const [markdown, text] of Object.entries(cases))
      expect(toSlackText(markdown), markdown).toBe(text);
  });

  it("#8588: code in a line leaves the words around it as they were written", () => {
    const cases = {
      "`-v` - says more": "`-v` - says more",
      "`a` + `b` or `a` * `b`": "`a` + `b` or `a` * `b`",
      "`a` > `b` # not a heading": "`a` &gt; `b` # not a heading",
      "**Run `pnpm i` first**, then **`pnpm test`**": "*Run `pnpm i` first*, then *`pnpm test`*",
      "- `a` is ~~`b`~~ *`c`*": "• `a` is ~`b`~ _`c`_",
      "## Use `a` now\n# `b`": "*Use `a` now*\n*`b`*",
    };
    for (const [markdown, text] of Object.entries(cases))
      expect.soft(toSlackText(markdown), markdown).toBe(text);
  });

  it("#4187: code between lines of ~~~ stays as it is too, and is shown as code", () => {
    const code = "**a** < [b](https://b.example)\n# not a heading\n~~";
    const shown = "**a** &lt; [b](https://b.example)\n# not a heading\n~~";
    for (const [text, there] of [
      [`**so**\n~~~ts\n${code}\n~~~\n**it is**`, `*so*\n\`\`\`\n${shown}\n\`\`\`\n*it is*`],
      [`~~~~\n${code}\n~~~\n~~~~~  \n**so**`, `\`\`\`\n${shown}\n~~~\n\`\`\`\n*so*`],
      // It ends with the text.
      [`~~~\n${code}`, `\`\`\`\n${shown}`],
      // With such marks inside, its own stay.
      ["~~~\n```\n**a**\n```\n~~~", "~~~\n```\n**a**\n```\n~~~"],
      ["```\n~~~\n**a**\n```\n**b**", "```\n~~~\n**a**\n```\n*b*"],
      ["it is ~~~**so**", "it is ~~~*so*"],
    ])
      expect(toSlackText(text!), text).toBe(there);
  });

  it("#4187: a text is never sent longer than it was measured, whatever is in it", () => {
    const pieces = [
      ..."&<>*_~`#-[]()!|. \n\u0000a1",
      ...["重", "**", "~~", "~~~", "```", "~~~ts\n", "\n# ", "\n- ", "\n> ", "&amp;", "https://"],
      ...[
        "https://a.example/b",
        "[a](https://b.example)",
        "[a.example](https://b.example)",
        "word",
      ],
    ];
    // The same each time.
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 5_000; round += 1) {
      const text = Array.from({ length: 1 + next(30) }, () => pieces[next(pieces.length)]).join("");
      expect(toSlackText(text).length, JSON.stringify(text)).toBeLessThanOrEqual(
        chatLength("slack", text),
      );
    }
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
    ["addresses", "https://a".repeat(1_250)],
    ["an address and its brackets", `https://a${")".repeat(11_000)}`],
    ["an address and what may close it", `https://a${"&amp;*".repeat(1_100)}`],
    ["lines of ~~~", "~~~~ x\n~~~\n".repeat(1_100)],
    ["~~~ and spaces", `~~~\na\n~~~${" ~".repeat(5_500)}`],
    ["links with long names", `[${"a.".repeat(480)}](https://x.example)`.repeat(11)],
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
    for (const secret of [canary, `xoxb-${TEAM}`, "slack-code", TEAM_NAME]) {
      expect(kept).not.toContain(secret);
      expect(world.lines.join("\n")).not.toContain(secret);
    }
  });
});
