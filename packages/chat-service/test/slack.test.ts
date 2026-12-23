import type { ChatDelivery } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineRoom, type Kept, type Parts, type RoomSocket } from "../src/handler.ts";
import { createSlack, toSlackText, type SlackMethod } from "../src/slack.ts";
import { LINES } from "../src/words.ts";
import { engineKey } from "./stand-ins.ts";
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
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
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
  const ready = async () => {
    const engine = await world.engine();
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
    return { engine, linkId, send };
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

  it("#4187: is confirmed only once it is gone everywhere, and is seen through without the engine", async () => {
    const store = new Map<string, unknown>([["link:link-1", { installationId: "slack:T0" }]]);
    const told: string[] = [];
    let reached = false;
    const end = async (_: string, linkId: string) => {
      if (!reached) throw new Error("away");
      told.push(linkId);
    };
    const kept: Kept = {
      get: <T>(key: string) => store.get(key) as T | undefined,
      put: (key, value) => void store.set(key, value),
      delete: (key) => void store.delete(key),
      list: <T>(prefix: string) =>
        [...store].filter(([key]) => key.startsWith(prefix)) as [string, T][],
      wakeAt: () => {},
    };
    const answers: object[] = [];
    const socket: RoomSocket = {
      state: { id: "s", nonce: "", signed: true, at: 0 },
      send: (text) => answers.push(JSON.parse(text)),
      close: () => {},
    };
    const working: Promise<unknown>[] = [];
    const parts = { now: Date.now, log: () => {}, installation: () => ({ end }) };
    const room = new EngineRoom("engine", parts as unknown as Parts, {
      kept,
      background: (work) => void working.push(work),
      sockets: () => [socket],
    });
    const ask = JSON.stringify({ t: "call", id: "c1", kind: "end", linkId: "link-1" });
    await room.message(socket, ask);
    expect(answers.at(-1)).toMatchObject({ ok: false });
    expect(store.has("link:link-1")).toBe(false);
    reached = true;
    await room.wake();
    await Promise.all(working);
    expect(told).toEqual(["link-1"]);
    expect([...store.keys()].filter((key) => key.includes("link-1"))).toEqual([]);
    await room.message(socket, ask);
    expect(answers.at(-1)).toMatchObject({ ok: true, value: null });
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
