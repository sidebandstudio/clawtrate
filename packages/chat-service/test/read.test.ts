// A bot that may read its linked Slack channel (#4187): what lets it, what stops it, and what of a
// message is passed on.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_READ_MAX_BYTES,
  CHAT_READ_TEXT_MAX,
  utf8Length,
  type ChatRead,
  type ChatStarted,
} from "@clawtrate/core";
import { MINUTE } from "../src/room.ts";
import { BOT, engineKey, type StandInEngine, type Written } from "./stand-ins.ts";
import { ANA, createWorld, declined, FACE, TEAM, type World } from "./world.ts";

let world: World;
beforeEach(async () => {
  world = await createWorld({ reads: true });
  world.slack.channels.set("C0OTHER", { name: "random" }).set("C0GENERAL", { name: "general" });
});
afterEach(() => world.close());

const GRANTED = "chat:write,channels:history,channels:read";
/** How a link says in the store that its channel may be read. */
const MARK = '\\"reads\\":true';
const refused = (why: string) => ({ ok: false, why });
const OFF = { ok: true, value: { messages: null, why: "off" } };
const TOO_SOON = { ok: true, value: { messages: null, why: "slow-down" } };

const linked = async (engine: StandInEngine, { user = ANA, linkId = "link-1" } = {}) => {
  const { request } = await world.signIn(engine, user);
  await world.post(world.event(world.mention("here", {}, user)));
  await engine.seen("place", (one) => one.request === request);
  const link = { kind: "link", linkId, request, placeId: "C0GENERAL", face: FACE };
  expect(await engine.call(link)).toMatchObject({ ok: true });
  await world.host.settled();
};
/** From `read-on` to what `finish` answers, with what someone allows at Slack. */
const turnsOn = async (
  engine: StandInEngine,
  { user = ANA, team = TEAM, linkId = "link-1", scope = GRANTED } = {},
) => {
  const { value } = (await engine.call({ kind: "read-on", linkId })) as { value: ChatStarted };
  const { there, cookie } = await world.open(value.url);
  const code = world.approve(user, team);
  world.slack.codes.get(code)!.scope = scope;
  const back = await world.comeBack(there!.searchParams.get("state")!, cookie, code);
  return engine.call({ kind: "finish", request: value.request, code: back.code });
};
const reads = (engine: StandInEngine, more: object = {}) =>
  engine.call({
    kind: "read",
    linkId: "link-1",
    of: "channel",
    threadId: null,
    before: "1800000100.000000",
    ...more,
  });
const given = async (answer: ReturnType<typeof reads>) =>
  ((await answer) as { value: Extract<ChatRead, { messages: object }> }).value;
const at = (n: number) => `18000000${String(n).padStart(2, "0")}.000100`;
const writes = (...messages: Partial<Written>[]) =>
  world.slack.written.set(
    "C0GENERAL",
    messages.map((one, n) => ({ ts: at(n), user: "U0BEN", text: `message ${n}`, ...one })),
  );
const looked = () => world.slack.calls.filter(({ method }) => method.startsWith("conversations."));

describe("turning it on", () => {
  it("#4187: Slack is asked for two permissions more, and the channel's name comes back", async () => {
    const engine = await world.engine();
    await linked(engine);
    const { value } = (await engine.call({ kind: "read-on", linkId: "link-1" })) as {
      value: ChatStarted;
    };
    const { there } = await world.open(value.url);
    const asked = there!.searchParams.get("scope")!.split(",");
    expect(asked).toContain("im:history");
    expect(asked.slice(-2)).toEqual(["channels:history", "channels:read"]);
    const usual = (await engine.call({ kind: "start", service: "slack" })) as {
      value: ChatStarted;
    };
    const usually = (await world.open(usual.value.url)).there!.searchParams.get("scope");
    expect(usually).toBe(asked.slice(0, -2).join(","));

    expect(await turnsOn(engine)).toMatchObject({
      ok: true,
      value: { reading: "link-1", name: "general" },
    });
    expect((await world.engine()).ready).toMatchObject({ reads: true, reading: [] });
  });

  it("#4187: an engine that comes back hears which links may be read", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    expect(engine.ready).toMatchObject({ reads: true, reading: [] });
    await linked(engine);
    await turnsOn(engine);
    expect((await world.engine({}, own)).ready).toMatchObject({ reading: ["link-1"] });
  });

  it("#4187: another person's Slack account and another workspace change nothing", async () => {
    const engine = await world.engine();
    await linked(engine);
    expect(await turnsOn(engine, { user: "U0BEN" })).toMatchObject(refused("not-yours"));
    expect(await reads(engine)).toMatchObject(OFF);
    expect(world.slack.of("auth.revoke")).toEqual([]);
    expect(await turnsOn(engine, { team: "T0ELSE" })).toMatchObject(refused("not-yours"));
    expect(await reads(engine)).toMatchObject(OFF);
    // The one nobody needs is ended, and the link's own goes on.
    expect(world.slack.of("auth.revoke").map(({ token }) => token)).toEqual([
      expect.stringMatching(/T0ELSE$/),
    ]);
    expect(world.host.everything()).not.toMatch(/hold:|request:|\\"reads/);
    await world.post(world.event(world.mention("still there?")));
    expect(await engine.seen("event")).toMatchObject({ text: "still there?" });
  });

  it("#4187: without both permissions it stays off", async () => {
    const engine = await world.engine();
    await linked(engine);
    for (const scope of ["chat:write", "chat:write,channels:history", "chat:write,channels:read"])
      expect(await turnsOn(engine, { scope }), scope).toMatchObject(refused("refused"));
    expect(await reads(engine)).toMatchObject(OFF);
    expect(looked()).toEqual([]);
  });

  it("#4187: a page the person said no on, a used code and another engine turn nothing on", async () => {
    const engine = await world.engine();
    const other = await world.engine();
    await linked(engine);
    const begin = async () => {
      const { value } = (await engine.call({ kind: "read-on", linkId: "link-1" })) as {
        value: ChatStarted;
      };
      return { ...value, ...(await world.open(value.url)) };
    };
    const no = await begin();
    const state = no.there!.searchParams.get("state")!;
    const query = new URLSearchParams({ error: "access_denied", state });
    const refusal = await world.get(`/slack/return?${query}`, { cookie: no.cookie });
    const denied = { kind: "finish", ...(await declined(refusal)) };
    expect(denied.request).toBe(no.request);
    expect(await engine.call(denied)).toMatchObject(refused("declined"));
    expect(await reads(engine)).toMatchObject(OFF);
    expect(await engine.call(denied)).toMatchObject(refused("expired"));

    const late = await begin();
    world.pass(10 * MINUTE + 1);
    const gone = await world.comeBack(
      late.there!.searchParams.get("state")!,
      late.cookie,
      world.approve(),
    );
    expect(gone.status).toBe(410);

    const mine = await begin();
    const back = await world.comeBack(
      mine.there!.searchParams.get("state")!,
      mine.cookie,
      world.approve(),
    );
    const finish = { kind: "finish", request: mine.request, code: back.code };
    expect(await other.call(finish)).toMatchObject(refused("not-yours"));
    expect(await other.call({ kind: "read-on", linkId: "link-1" })).toMatchObject(
      refused("refused"),
    );
    expect(await reads(engine)).toMatchObject(OFF);
    expect(await engine.call(finish)).toMatchObject({ ok: true });
    expect(await engine.call(finish)).toMatchObject(refused("expired"));
  });

  it("#4187: given up while Slack answers, it stays off", async () => {
    const engine = await world.engine();
    await linked(engine);
    for (const how of ["read-off", "end"]) {
      const release = world.slack.hold("users.conversations");
      const on = turnsOn(engine);
      const before = world.slack.of("users.conversations").length;
      await expect.poll(() => world.slack.of("users.conversations").length).toBeGreaterThan(before);
      expect(await engine.call({ kind: how, linkId: "link-1" })).toMatchObject({ ok: true });
      release();
      expect(await on, how).toMatchObject({ ok: false });
      expect(await reads(engine), how).toMatchObject(OFF);
      expect(world.host.everything(), how).not.toContain(MARK);
    }
  });

  it("#4187: a mention while it is being turned on goes to the bot, and chooses no channel", async () => {
    const engine = await world.engine();
    await linked(engine);
    const release = world.slack.hold("users.conversations");
    const on = turnsOn(engine);
    await expect.poll(() => world.slack.of("users.conversations").length).toBe(1);
    const places = engine.frames.filter(({ t }) => t === "place").length;
    await world.post(world.event(world.mention("Which lamp?")));
    expect(await engine.seen("event")).toMatchObject({ kind: "message", text: "Which lamp?" });
    release();
    expect(await on).toMatchObject({ ok: true, value: { reading: "link-1" } });
    await world.host.settled();
    expect(engine.frames.filter(({ t }) => t === "place")).toHaveLength(places);
    expect(world.host.everything()).not.toContain("hold:");
  });

  it("#4187: given up for linking another channel while Slack answers, that linking goes on", async () => {
    const engine = await world.engine();
    await linked(engine);
    await world.link(engine, { linkId: "link-own" });
    const before = world.slack.of("oauth.v2.access").length;
    const release = world.slack.hold("oauth.v2.access");
    const on = turnsOn(engine);
    await expect.poll(() => world.slack.of("oauth.v2.access").length).toBeGreaterThan(before);
    await engine.call({ kind: "read-off", linkId: "link-1" });
    const { value } = (await engine.call({ kind: "channel", linkId: "link-own" })) as {
      value: { request: string };
    };
    release();
    expect(await on).toMatchObject({ ok: false });
    await world.post(world.event(world.mention("here", { channel: "C0OTHER" })));
    const { request } = value;
    expect(await engine.seen("place", (one) => one.request === request)).toMatchObject({
      place: { placeId: "C0OTHER" },
    });
    const link = { kind: "link", linkId: "link-2", request, placeId: "C0OTHER", face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true });
    expect(await reads(engine)).toMatchObject(OFF);
  });

  it("#4187: a private or archived channel and a person's own conversation can't be read", async () => {
    const engine = await world.engine();
    await linked(engine);
    for (const state of [{ is_private: true } as const, { is_archived: true } as const]) {
      world.slack.channels.set("C0GENERAL", { name: "general", ...state });
      expect(await turnsOn(engine)).toMatchObject(refused("refused"));
    }
    await world.link(engine, { linkId: "link-own" });
    expect(await turnsOn(engine, { linkId: "link-own" })).toMatchObject(refused("refused"));
    expect(world.host.everything()).not.toContain(MARK);
  });

  it("#4187: with the setting off it isn't offered, and both calls are refused", async () => {
    await world.close();
    world = await createWorld();
    const engine = await world.engine();
    expect(engine.ready).not.toHaveProperty("reads");
    expect(engine.ready).not.toHaveProperty("reading");
    await linked(engine);
    expect(await engine.call({ kind: "read-on", linkId: "link-1" })).toMatchObject(
      refused("refused"),
    );
    expect(await reads(engine)).toMatchObject(refused("refused"));
    expect(looked()).toEqual([]);
  });
});

describe("one read", () => {
  let engine: StandInEngine;
  beforeEach(async () => {
    engine = await world.engine();
    await linked(engine);
  });

  it("#4187: gives the last fifteen messages before the question, oldest first, and asks for no more", async () => {
    await turnsOn(engine);
    writes(...Array.from({ length: 20 }, () => ({})));
    const { messages } = await given(reads(engine, { before: at(18) }));
    expect(messages.map(({ text }) => text)).toEqual(
      Array.from({ length: 15 }, (_, n) => `message ${n + 3}`),
    );
    expect(looked().map(({ body }) => body)).toEqual([
      { channel: "C0GENERAL", latest: at(18), inclusive: "false", limit: "15" },
    ]);
  });

  it("#4187: takes no sixteenth message and none after the question, whatever Slack answers", async () => {
    await turnsOn(engine);
    const messages = Array.from({ length: 20 }, (_, n) => ({
      ts: at(20 - n),
      user: "U0BEN",
      text: `${20 - n}`,
    }));
    world.slack.next("conversations.history", { answer: { ok: true, messages } });
    const read = await given(reads(engine, { before: at(19) }));
    expect(read.messages.map(({ text }) => Number(text))).toEqual(
      Array.from({ length: 15 }, (_, n) => n + 4),
    );
  });

  it("#4187: gives a thread from its beginning, says that it goes on, and goes on where it ended", async () => {
    await turnsOn(engine);
    const thread_ts = at(0);
    writes(...Array.from({ length: 20 }, (_, n) => (n === 7 ? {} : { thread_ts })));
    const thread = { of: "thread", threadId: thread_ts };
    const first = await given(reads(engine, thread));
    expect(first).toMatchObject({ more: true });
    expect(first.messages).toHaveLength(15);
    expect(first.messages[0]!.text).toBe("message 0");
    const after = first.messages.at(-1)!.at;
    world.pass(MINUTE);
    const second = await given(reads(engine, { ...thread, after }));
    expect(second).not.toHaveProperty("more");
    expect(second.messages.map(({ text }) => text)).toEqual(
      [16, 17, 18, 19].map((n) => `message ${n}`),
    );
    expect(looked().at(-1)!.body).toMatchObject({ ts: thread_ts, oldest: after });
  });

  it("#4187: reads no other channel, whatever the engine asks for", async () => {
    await turnsOn(engine);
    writes({});
    world.slack.joined.add("C0OTHER");
    await reads(engine, { channel: "C0OTHER", placeId: "C0OTHER" });
    expect(looked().map(({ body }) => body.channel)).toEqual(["C0GENERAL"]);
    // Not a thread's, not a time, and nothing to go on from in a channel.
    for (const more of [
      { of: "all" },
      { of: "thread" },
      { threadId: at(0) },
      { before: "now please" },
      { after: at(0) },
      { of: "thread", threadId: "../C0OTHER" },
    ])
      expect(await reads(engine, more), JSON.stringify(more)).toMatchObject(refused("refused"));
    expect(looked()).toHaveLength(1);
    const messages = [{ ts: at(3), thread_ts: at(2), user: "U0BEN", text: "of another thread" }];
    world.slack.next("conversations.replies", { answer: { ok: true, messages } });
    const thread = await given(reads(engine, { of: "thread", threadId: at(0) }));
    expect(thread.messages).toEqual([]);
  });

  it("#4187: once a minute for each workspace and each way, also by two links", async () => {
    const other = await world.engine();
    await linked(other, { user: "U0BEN", linkId: "link-ben" });
    await turnsOn(engine);
    await turnsOn(other, { user: "U0BEN", linkId: "link-ben" });
    writes({}, {});
    const theirs = { linkId: "link-ben" };
    const thread = { of: "thread", threadId: at(0) };
    expect((await given(reads(engine))).messages).toHaveLength(2);
    expect(await reads(engine)).toMatchObject(TOO_SOON);
    expect(await reads(other, theirs)).toMatchObject(TOO_SOON);
    // The other way of reading has a minute of its own.
    expect((await given(reads(other, { ...theirs, ...thread }))).messages).toHaveLength(1);
    expect(await reads(engine, thread)).toMatchObject(TOO_SOON);
    // Signing in again begins no new minute.
    await turnsOn(engine);
    expect(await reads(engine)).toMatchObject(TOO_SOON);
    expect(looked()).toHaveLength(2);
    world.pass(MINUTE);
    expect((await given(reads(other, theirs))).messages).toHaveLength(2);
  });

  it("#4187: says so when Slack itself wants more time, and tries nothing again", async () => {
    await turnsOn(engine);
    world.slack.next("conversations.history", { status: 429, headers: { "retry-after": "1" } });
    expect(await reads(engine)).toMatchObject(TOO_SOON);
    expect(world.slack.refused).toEqual(["conversations.history"]);
    world.pass(MINUTE);
    world.slack.next("conversations.history", { drop: true });
    expect(await reads(engine)).toMatchObject({ value: { messages: null, why: "no-answer" } });
    expect(looked()).toHaveLength(1);
  });

  it("#4187: nothing is read before it is on, once it is off, or by a new link in its place", async () => {
    writes({});
    expect(await reads(engine)).toMatchObject(OFF);
    await turnsOn(engine);
    expect(await engine.call({ kind: "read-off", linkId: "link-1" })).toMatchObject({ ok: true });
    expect(await reads(engine)).toMatchObject(OFF);
    await turnsOn(engine);
    await linked(engine, { linkId: "link-2" });
    expect(await reads(engine, { linkId: "link-2" })).toMatchObject(OFF);
    expect(await reads(engine)).toMatchObject(OFF);
    expect(looked()).toEqual([]);
  });

  it("#4187: turned off while Slack answers, nothing of that answer is passed on", async () => {
    await turnsOn(engine);
    writes({ text: "the harvest is on Friday" });
    const release = world.slack.hold("conversations.history");
    const read = reads(engine);
    await expect.poll(() => looked().length).toBe(1);
    expect(await engine.call({ kind: "read-off", linkId: "link-1" })).toMatchObject({ ok: true });
    release();
    expect(await read).toMatchObject(OFF);
    expect(JSON.stringify(engine.frames)).not.toContain("harvest");
  });

  it("#4187: ends once the app may not read there any more, and the engine hears it", async () => {
    for (const error of ["not_in_channel", "channel_not_found", "is_archived", "missing_scope"]) {
      await turnsOn(engine);
      const heard = engine.frames.filter(({ t }) => t === "read-over").length;
      world.slack.next("conversations.history", { answer: { ok: false, error } });
      expect(await reads(engine), error).toMatchObject(OFF);
      expect(engine.frames.filter(({ t }) => t === "read-over")).toHaveLength(heard + 1);
      expect(world.host.everything(), error).not.toContain(MARK);
      world.pass(MINUTE);
    }
    // The link itself goes on.
    await world.post(world.event(world.mention("still there?")));
    expect(await engine.seen("event")).toMatchObject({ text: "still there?" });
  });

  it("#4187: ends with the workspace's sign-in, as the link does", async () => {
    await turnsOn(engine);
    world.slack.next("conversations.history", { answer: { ok: false, error: "token_revoked" } });
    expect(await reads(engine)).toMatchObject(OFF);
    expect(await engine.seen("event", (one) => one.kind === "removed")).toMatchObject({
      why: "sign-in-ended",
    });
  });
});

describe("what is passed on of a message", () => {
  let engine: StandInEngine;
  beforeEach(async () => {
    engine = await world.engine();
    await linked(engine);
    await turnsOn(engine);
  });

  it("#4187: whose it is by a number alone, and Slack's codes as what they stand for", async () => {
    writes(
      { text: "<@U0CAT> see <#C0OTHER|random> &amp; <https://example.com/a|the plan>" },
      { user: ANA, text: "<@U0BEN> <!here> thanks" },
      { user: BOT, bot_id: "B0APP", text: `<@${ANA}> done` },
      { user: "U0CAT", text: "<!subteam^S0TEAM|@crew> <https://example.com/b> <#C0SECRET>" },
      { user: undefined, bot_id: "B0OTHER", subtype: "bot_message", text: "built" },
      { subtype: "channel_join", text: "<@U0BEN> has joined the channel" },
      {
        text: "",
        files: [{ id: "F0", name: "plan.pdf", url_private: "https://files.slack.com/x" }],
        reactions: [{ name: "eyes", users: ["U0CAT"] }],
        user_profile: { real_name: "Ben" },
      },
      { text: "", attachments: [{ text: "a preview" }] },
    );
    const { messages } = await given(reads(engine));
    expect(messages).toEqual([
      { at: at(0), by: 1, text: "@Person 2 see #random & the plan (https://example.com/a)" },
      { at: at(1), by: "you", text: "@Person 1 @here thanks" },
      { at: at(2), by: "app", text: "@The person done" },
      { at: at(3), by: 2, text: "@crew https://example.com/b #another-channel" },
      { at: at(4), by: 3, text: "built" },
      { at: at(6), by: 1, text: "", files: ["plan.pdf"] },
    ]);
    expect(JSON.stringify(messages)).not.toMatch(/U0|C0|S0|B0|F0|eyes|Ben|preview/);
  });

  it("#4187: the app's own posts are its own when Slack names no user for them", async () => {
    const post = { user: undefined, subtype: "bot_message", bot_id: "B0APP", username: "Otto" };
    writes(
      { ...post, app_id: "A0CLAWTRATE", text: "The light is on." },
      { ...post, bot_profile: { app_id: "A0CLAWTRATE", name: "Otto" }, text: "It still is." },
      { ...post, app_id: "A0ELSE", bot_id: "B0ELSE", text: "Built." },
      { text: "Thanks." },
    );
    const { messages } = await given(reads(engine));
    expect(messages.map(({ by }) => by)).toEqual(["app", "app", 1, 2]);
  });

  it("#4187: a long message is cut, and of too many words the oldest go", async () => {
    writes(...Array.from({ length: 15 }, () => ({ text: "€".repeat(CHAT_READ_TEXT_MAX + 1) })));
    const { left, messages } = await given(reads(engine));
    expect(messages.every(({ cut, text }) => cut && text.length === CHAT_READ_TEXT_MAX)).toBe(true);
    expect(left).toBe(15 - messages.length);
    expect(messages.at(-1)!.at).toBe(at(14));
    expect(utf8Length(JSON.stringify(messages))).toBeLessThan(CHAT_READ_MAX_BYTES + 100);
  });

  it("#4187: no text, name or person of a read is in the store, a log or an error", async () => {
    const canary = "canary-7f3a";
    writes({ text: `${canary}-text`, user: "U0CANARY", files: [{ name: `${canary}.pdf` }] });
    world.slack.channels.set("C0GENERAL", { name: canary });
    expect(await turnsOn(engine)).toMatchObject({ value: { name: canary } });
    expect(JSON.stringify(await reads(engine))).toContain(`${canary}-text`);
    world.pass(MINUTE);
    const error = `${canary}-error`;
    world.slack.next("conversations.history", { answer: { ok: false, error } });
    expect(JSON.stringify(await reads(engine))).not.toContain(canary);
    await world.host.settled();
    const kept = world.host.everything();
    expect(kept).toContain(MARK);
    for (const secret of [canary, "U0CANARY", at(0)]) {
      expect(kept).not.toContain(secret);
      expect(world.lines.join("\n")).not.toContain(secret);
    }
  });
});
