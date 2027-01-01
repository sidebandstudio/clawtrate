import type { ChatBegun, ChatStarted } from "@clawtrate/core";
import { CHAT_FRAME_MAX_BYTES, CHAT_PROTOCOL } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CALLS_A_MINUTE, CLOSED, FRAMES_A_MINUTE, STARTS_A_DAY } from "../src/engine-room.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { LINES, PAGES } from "../src/words.ts";
import { connectEngine, engineKey, slackRequest, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, declined, FACE, ORIGIN, TEAM, TEAM_NAME, type World } from "./world.ts";

let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(() => world.close());

const started = async (engine: { call(body: object): Promise<unknown> }) =>
  ((await engine.call({ kind: "start", service: "slack" })) as { value: ChatStarted }).value;

describe("an engine's socket", () => {
  it("#4187: an engine signs in with the key its id is made from", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    expect(engine.ready).toMatchObject({ engineId: own.id, links: [], ended: [] });
    expect(engine.frames[0]).toMatchObject({ t: "hello", origin: ORIGIN });
  });

  it("#4187: another key, a forged signature or an old one opens nothing", async () => {
    const own = engineKey();
    const first = await world.engine({}, own);
    const { port } = world.host;
    const refused = `closed ${CLOSED.refused}`;
    // Another engine's id with one's own key.
    await expect(connectEngine(port, engineKey(), { as: own.id })).rejects.toThrow(refused);
    await expect(
      connectEngine(port, own, { signature: () => Buffer.alloc(64).toString("base64url") }),
    ).rejects.toThrow(refused);
    // The one that was let in is still there: none of these took its place.
    expect(await first.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
  });

  it("#4187: an engine of another version of what the two say to each other doesn't get in", async () => {
    const { port } = world.host;
    for (const [protocol, code] of [
      [CHAT_PROTOCOL - 1, CLOSED.outdated],
      [CHAT_PROTOCOL + 1, CLOSED.refused],
    ] as const)
      await expect(connectEngine(port, engineKey(), { protocol })).rejects.toThrow(
        `closed ${code}`,
      );
  });

  it("#4187: a newer socket of the same engine takes over", async () => {
    const own = engineKey();
    const first = await world.engine({}, own);
    const second = await world.engine({}, own);
    expect(await first.closed).toBe(CLOSED.replaced);
    expect(await second.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
  });

  it("#4187: a frame too large, or no frame at all, closes the socket", async () => {
    const large = await world.engine();
    large.send(JSON.stringify({ t: "call", id: "c1", text: "x".repeat(CHAT_FRAME_MAX_BYTES) }));
    expect(await large.closed).toBe(CLOSED.frame);
    const none = await world.engine();
    none.send("[]");
    expect(await none.closed).toBe(CLOSED.frame);
  });

  it("#4187: more calls in a minute than the bound are refused, and the socket stays", async () => {
    const engine = await world.engine();
    const answers = await Promise.all(
      Array.from({ length: CALLS_A_MINUTE + 5 }, () =>
        engine.call({ kind: "face", linkId: "none", face: FACE }),
      ),
    );
    expect(answers.filter((one) => !one.ok && one.why === "full")).toHaveLength(5);
    world.pass(61_000);
    expect(await engine.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
  });
});

describe("one day of an engine", () => {
  it("#4187: a flood of frames closes that one socket, and no other engine notices", async () => {
    const own = engineKey();
    const flood = await world.engine({}, own);
    const other = await world.engine();
    // One that nothing is linked to is closed long before.
    await world.link(flood, { user: "U0BEN", linkId: "link-2" });
    await world.link(other);
    for (let i = 0; i <= FRAMES_A_MINUTE; i += 1)
      flood.send({ t: "got", linkId: "none", eventId: `e${i}`, result: "duplicate" });
    expect(await flood.closed).toBe(CLOSED.busy);
    await world.post(world.event(world.direct("still there?")));
    expect(await other.seen("event")).toMatchObject({ text: "still there?" });
    expect(await other.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
    // The same engine is welcome again once the minute is over.
    world.pass(61_000);
    const again = await world.engine({}, own);
    expect(await again.call({ kind: "start", service: "slack" })).toMatchObject({ ok: true });
  });

  it("#4187: an engine may begin only so many links, also after a restart", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const once = async (from: typeof engine) => {
      const answer = await from.call({ kind: "start", service: "slack" });
      if (!answer.ok) return answer.why;
      const { request } = answer.value as ChatStarted;
      expect(await from.call({ kind: "cancel", request })).toMatchObject({ ok: true });
      return "started";
    };
    for (let i = 0; i < STARTS_A_DAY; i += 1) expect(await once(engine)).toBe("started");
    expect(await once(engine)).toBe("full");
    await world.restart();
    const again = await world.engine({}, own);
    expect(await once(again)).toBe("full");
    world.pass(24 * 60 * 60_000);
    expect(await once(again)).toBe("started");
  });
});

describe("linking", () => {
  it("#4187: a person signs in at Slack and links a bot to their private conversation", async () => {
    const engine = await world.engine();
    const { request, url } = await started(engine);
    const browser = await world.open(url);
    expect(browser.status).toBe(302);
    expect(browser.header).toMatch(/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    expect(browser.there!.origin + browser.there!.pathname).toBe(
      "https://slack.com/oauth/v2/authorize",
    );
    expect(browser.there!.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/slack/return`);
    const code = world.approve();
    const back = await world.comeBack(
      browser.there!.searchParams.get("state")!,
      browser.cookie,
      code,
    );
    expect(back.page).toContain("Go back to Clawtrate to finish linking.");
    // Nobody holds a sign-in yet: Slack is asked only once the engine that began it finishes.
    expect(world.slack.calls).toEqual([]);
    const finished = await engine.call({ kind: "finish", request, code: back.code });
    expect(finished).toMatchObject({
      ok: true,
      value: {
        workspace: TEAM_NAME,
        // The way to that person's conversation with the app.
        appId: "A0CLAWTRATE",
        places: [
          {
            name: "",
            place: {
              service: "slack",
              installationId: `slack:${TEAM}`,
              workspaceId: TEAM,
              placeId: ANA,
              senderId: ANA,
              audience: "private",
            },
          },
        ],
      },
    });
    const link = { kind: "link", linkId: "link-1", request, placeId: ANA, face: FACE };
    expect(await engine.call(link)).toMatchObject({ ok: true, value: null });
    // It is this engine's alone.
    expect((await world.engine()).ready.links).toEqual([]);
  });

  it("#4187: the address works in the browser that opened it and in no other", async () => {
    const engine = await world.engine();
    const { request, url } = await started(engine);
    const own = await world.open(url);
    // A copied address, opened somewhere else.
    expect((await world.open(url)).status).toBe(410);
    const state = own.there!.searchParams.get("state")!;
    const code = world.approve();
    // A copied return, without the cookie and with another one.
    expect((await world.comeBack(state, "", code)).code).toBeNull();
    const other = await world.open((await started(engine)).url);
    expect((await world.comeBack(state, other.cookie, code)).code).toBeNull();
    // Another request's state with this browser's cookie.
    const otherState = other.there!.searchParams.get("state")!;
    expect((await world.comeBack(otherState, own.cookie, code)).code).toBeNull();
    const back = await world.comeBack(state, own.cookie, code);
    expect(back.code).not.toBeNull();
    // The same return a second time.
    expect((await world.comeBack(state, own.cookie, code)).code).toBeNull();
    expect(await engine.call({ kind: "finish", request, code: back.code })).toMatchObject({
      ok: true,
    });
  });

  it("#4187: only the engine that began it finishes it, once, with the right code", async () => {
    const engine = await world.engine();
    const other = await world.engine();
    const { request, url } = await started(engine);
    const browser = await world.open(url);
    const back = await world.comeBack(
      browser.there!.searchParams.get("state")!,
      browser.cookie,
      world.approve(),
    );
    const finish = { kind: "finish", request, code: back.code };
    expect(await other.call(finish)).toMatchObject({ ok: false, why: "not-yours" });
    expect(await engine.call({ ...finish, code: "wrong" })).toMatchObject({
      ok: false,
      why: "refused",
    });
    expect(await engine.call(finish)).toMatchObject({ ok: true });
    expect(await engine.call(finish)).toMatchObject({ ok: false, why: "used" });
    expect(world.slack.of("oauth.v2.access")).toHaveLength(1);
  });

  it("#4187: a request ends after ten minutes and leaves nothing behind", async () => {
    const engine = await world.engine();
    const { request, url } = await started(engine);
    const browser = await world.open(url);
    world.pass(10 * 60_000 + 1);
    const back = await world.comeBack(
      browser.there!.searchParams.get("state")!,
      browser.cookie,
      world.approve(),
    );
    expect(back.status).toBe(410);
    expect(await engine.call({ kind: "finish", request, code: "any" })).toMatchObject({
      ok: false,
      why: "expired",
    });
    await world.host.tick();
    expect(world.host.everything()).not.toContain("request:");
  });

  it("#4187: the device hears that an admin has to allow the app first, wherever Slack says so", async () => {
    const engine = await world.engine();
    const early = await started(engine);
    const browser = await world.open(early.url);
    const state = browser.there!.searchParams.get("state")!;
    const query = new URLSearchParams({ error: "app_not_admin_approved", state });
    const back = await world.get(`/slack/return?${query}`, { cookie: browser.cookie });
    const page = await back.text();
    expect(page).toContain(PAGES.admin.title);
    const code = /code=([A-Za-z0-9_-]+)"/.exec(page)![1]!;
    expect(await engine.seen("declined")).toMatchObject({ request: early.request, why: "admin" });
    const why = { ok: false, why: "admin" };
    const finish = { kind: "finish", request: early.request, code };
    expect(await engine.call(finish)).toMatchObject(why);
    expect(await engine.call(finish)).toMatchObject({ ok: false, why: "expired" });

    const late = await started(engine);
    const other = await world.open(late.url);
    const there = other.there!.searchParams.get("state")!;
    const returned = await world.comeBack(there, other.cookie, world.approve());
    const refusal = { ok: false, error: "app_not_admin_approved" };
    world.slack.next("oauth.v2.access", { answer: refusal });
    const again = { kind: "finish", request: late.request, code: returned.code };
    expect(await engine.call(again)).toMatchObject(why);
    expect(world.host.everything()).not.toMatch(/request:|sign-in/);
  });

  it("#4187: an installation for a whole organization is refused, and its sign-in ended", async () => {
    const engine = await world.engine();
    const { request, url } = await started(engine);
    const browser = await world.open(url);
    const code = world.approve();
    world.slack.codes.set(code, { ...world.slack.codes.get(code)!, organization: true });
    const state = browser.there!.searchParams.get("state")!;
    const back = await world.comeBack(state, browser.cookie, code);
    expect(await engine.call({ kind: "finish", request, code: back.code })).toMatchObject({
      ok: false,
      why: "refused",
    });
    expect(world.slack.of("auth.revoke").map(({ token }) => token)).toEqual([
      `Bearer xoxb-${TEAM}`,
    ]);
    expect(world.host.everything()).not.toContain("sign-in");
  });

  it("#4187: a request given up after signing in revokes that sign-in and deletes it", async () => {
    const engine = await world.engine();
    const { request } = await world.signIn(engine);
    expect(world.host.everything()).toContain("sign-in");
    expect(await engine.call({ kind: "cancel", request })).toMatchObject({ ok: true });
    expect(world.slack.of("auth.revoke")).toHaveLength(1);
    expect(world.host.everything()).not.toMatch(/sign-in|hold:|request:/);
  });

  it("#4187: the page behind 'Open Clawtrate' opens Slack in the app and leaves a link being made alone", async () => {
    const page = await world.get("/open/slack");
    expect(page.status).toBe(200);
    // What the browser needs for a link that is being made there.
    expect(page.headers.get("set-cookie")).toBeNull();
    const html = await page.text();
    expect(html).toContain('<a href="clawtrate://connections/slack">Open Clawtrate</a>');
    expect(html).not.toContain("Settings");
    expect((await world.get("/open/slack?team=T0TEAM")).status).toBe(200);
    expect((await world.post({ path: "/open/slack", init: { method: "POST" } })).status).toBe(405);
    expect((await world.get("/open/other")).status).toBe(404);
    const app = await world.get("/open");
    expect(app.headers.get("set-cookie")).toBeNull();
    const opens = await app.text();
    expect(opens).toContain('<a href="clawtrate://open">Open Clawtrate</a>');
    // Nothing of its own address goes into it.
    expect(await (await world.get("/open?bot=otto&text=hi")).text()).toBe(opens);
  });

  it("#8542: the Discord button opens Discord connections without passing along a conversation", async () => {
    const page = await world.get("/open/discord");
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    const html = await page.text();
    expect(html).toContain('<a href="clawtrate://connections/discord">Open Clawtrate</a>');
    expect(await (await world.get("/open/discord?channel=123")).text()).toBe(html);
    expect((await world.post({ path: "/open/discord", init: { method: "POST" } })).status).toBe(
      405,
    );
  });

  describe("a channel, by the link of one's own conversation", () => {
    const begin = async (engine: StandInEngine, linkId = "link-1") =>
      (await engine.call({ kind: "channel", linkId })) as { value: ChatBegun };
    const channel = (request: string, linkId = "link-2", placeId = "C0GENERAL") => ({
      kind: "link",
      linkId,
      request,
      placeId,
      face: FACE,
    });

    it("#4187: needs no new sign-in, only the mention there", async () => {
      const engine = await world.engine();
      await world.link(engine);
      world.slack.calls.length = 0;
      const { value } = await begin(engine);
      expect(value).toEqual({
        request: expect.any(String),
        until: expect.closeTo(world.now() + 10 * 60_000, -4),
      });
      await world.post(world.event(world.mention("here")));
      expect(await engine.seen("place")).toMatchObject({
        request: value.request,
        place: { placeId: "C0GENERAL", senderId: ANA, workspaceId: TEAM, audience: "shared" },
      });
      // Their own conversation isn't what this is for.
      const own = channel(value.request, "link-3", ANA);
      expect(await engine.call(own)).toMatchObject({ ok: false, why: "refused" });
      expect(await engine.call(channel(value.request))).toMatchObject({ ok: true });
      await world.post(world.event(world.mention("what now?")));
      expect(await engine.seen("event")).toMatchObject({ linkId: "link-2", text: "what now?" });
      expect(world.slack.of("oauth.v2.access")).toEqual([]);
    });

    it("#4187: is refused for a link that isn't this engine's own conversation", async () => {
      const engine = await world.engine();
      const other = await world.engine();
      await world.link(engine);
      const { value } = await begin(engine);
      await world.post(world.event(world.mention("here")));
      await engine.seen("place");
      await engine.call(channel(value.request));
      const refused = { ok: false, why: "refused" };
      expect(await other.call({ kind: "channel", linkId: "link-9" })).toMatchObject(refused);
      expect(await other.call({ kind: "channel", linkId: "link-1" })).toMatchObject(refused);
      expect(await engine.call({ kind: "channel", linkId: "link-2" })).toMatchObject(refused);
      expect(await engine.call({ kind: "channel" })).toMatchObject(refused);
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
    });

    it("#4187: is over with that link, and with it the sign-in", async () => {
      const engine = await world.engine();
      await world.link(engine);
      const { value } = await begin(engine);
      await world.post(world.event(world.mention("here")));
      await engine.seen("place");
      await engine.call({ kind: "end", linkId: "link-1" });
      expect(world.slack.of("auth.revoke")).toHaveLength(1);
      expect(await engine.call(channel(value.request))).toMatchObject({
        ok: false,
        why: "expired",
      });
    });

    it("#4187: given up, it holds nothing any more", async () => {
      const engine = await world.engine();
      await world.link(engine);
      const { value } = await begin(engine);
      expect(world.host.everything()).toContain("hold:");
      expect(await engine.call({ kind: "cancel", request: value.request })).toMatchObject({
        ok: true,
      });
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
      expect(world.slack.of("auth.revoke")).toEqual([]);
    });

    it("#6401: an engine is told which requests hold what is written next, until each is let go", async () => {
      const own = engineKey();
      const engine = await world.engine({}, own);
      await world.link(engine);
      // One that still waits for its browser holds nothing.
      await started(engine);
      expect((await world.engine({}, own)).ready).not.toHaveProperty("requests");
      const again = await world.engine({}, own);
      const { request } = (await begin(again)).value;
      await world.post(world.event(world.mention("here")));
      await again.seen("place");
      const back = await world.engine({}, own);
      expect(back.ready.requests).toEqual([request]);
      expect(await back.seen("place")).toMatchObject({ request });
      // Over at once, also while its installation can't be reached.
      world.host.lost.add("release");
      expect(await back.call({ kind: "cancel", request })).toMatchObject({ ok: false });
      expect(await back.call(channel(request))).toMatchObject({ ok: false, why: "expired" });
      const later = await world.engine({}, own);
      expect(later.ready.requests).toEqual([request]);
      world.host.lost.delete("release");
      expect(await later.call({ kind: "cancel", request })).toMatchObject({ ok: true });
      expect(later.frames).not.toContainEqual(expect.objectContaining({ t: "place" }));
      expect(world.host.everything()).not.toContain("hold:");
      expect((await world.engine({}, own)).ready).not.toHaveProperty("requests");
      expect(world.slack.of("auth.revoke")).toEqual([]);
    });

    it("#6401: one that could not be let go is over with its time", async () => {
      const own = engineKey();
      const engine = await world.engine({}, own);
      await world.link(engine);
      const { request } = (await begin(engine)).value;
      world.host.lost.add("release");
      await engine.call({ kind: "cancel", request });
      world.pass(11 * 60_000);
      await world.host.tick();
      await world.host.settled();
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
      expect((await world.engine({}, own)).ready).not.toHaveProperty("requests");
    });

    it("#6401: given up before its installation has it, it holds nothing there after", async () => {
      const own = engineKey();
      const engine = await world.engine({}, own);
      await world.link(engine);
      const { hold } = InstallationRoom.prototype;
      const { promise: gate, resolve: goes } = Promise.withResolvers<void>();
      const holds = vi
        .spyOn(InstallationRoom.prototype, "hold")
        .mockImplementationOnce(async function (this: InstallationRoom, given) {
          await gate;
          return hold.call(this, given);
        });
      onTestFinished(() => (goes(), holds.mockRestore()));
      engine.send({ t: "call", id: "begins", kind: "channel", linkId: "link-1" });
      await vi.waitFor(() => expect(holds).toHaveBeenCalled());
      const back = await world.engine({}, own);
      const [request] = back.ready.requests!;
      expect(await back.call({ kind: "cancel", request })).toMatchObject({ ok: true });
      goes();
      await world.host.settled();
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
    });

    it("#4187: begun twice, the mention is for the newest, also from another engine", async () => {
      const engine = await world.engine();
      const other = await world.engine();
      await world.link(engine);
      const first = (await begin(engine)).value.request;
      const second = (await begin(engine)).value.request;
      expect(world.host.everything().match(/hold:/g)).toHaveLength(1);
      await world.post(world.event(world.mention("here")));
      expect((await engine.seen("place")).request).toBe(second);
      expect(await engine.call(channel(first))).toMatchObject({ ok: false });
      await engine.call({ kind: "cancel", request: second });
      for (let i = 0; i < 6; i += 1) {
        await begin(engine);
        world.pass(1_000);
        const { request } = await world.signIn(other);
        await world.post(world.event(world.mention("here")));
        expect(await other.seen("place", (one) => one.request === request)).toBeDefined();
        await other.call({ kind: "cancel", request });
      }
    });

    it("#4187: counts as a link begun", async () => {
      const engine = await world.engine();
      await world.link(engine);
      for (let i = 1; i < STARTS_A_DAY; i += 1)
        expect(await begin(engine), `${i}`).toMatchObject({ ok: true });
      expect(await begin(engine)).toMatchObject({ ok: false, why: "full" });
    });

    it("#4187: begun again once the day's are used up, it leaves nothing to finish", async () => {
      const engine = await world.engine();
      await world.link(engine);
      for (let i = 1; i < STARTS_A_DAY; i += 1) await begin(engine);
      expect(world.host.everything()).toMatch(/hold:/);
      expect(await begin(engine)).toMatchObject({ ok: false, why: "full" });
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
      // So a mention there says what is missing, not to finish in Clawtrate.
      await world.post(world.event(world.mention("here")));
      await world.host.settled();
      expect(world.slack.of("chat.postEphemeral").map(({ body }) => body.text)).toEqual([
        LINES.channelNotLinked(),
      ]);
    });
  });

  it("#9167: refusing at Slack links nothing, and the engine hears of it at once", async () => {
    const engine = await world.engine();
    const { request, url } = await started(engine);
    const browser = await world.open(url);
    const state = browser.there!.searchParams.get("state")!;
    const back = await world.get(
      `/slack/return?${new URLSearchParams({ error: "access_denied", state })}`,
      { cookie: browser.cookie },
    );
    const finish = { kind: "finish", ...(await declined(back)) };
    expect(finish.request).toBe(request);
    expect(await engine.seen("declined")).toEqual({ t: "declined", request, why: "declined" });
    expect(world.host.everything()).not.toContain(finish.code);
    expect(await engine.call({ ...finish, code: "wrong" })).toMatchObject({
      ok: false,
      why: "refused",
    });
    expect(world.host.everything()).toContain("request:");
    expect(await engine.call(finish)).toMatchObject({ ok: false, why: "declined" });
    expect(world.host.everything()).not.toContain("request:");
    expect(await engine.call(finish)).toMatchObject({ ok: false, why: "expired" });
    expect(world.slack.calls).toEqual([]);

    // Any other word of Slack's is no choice of theirs.
    const next = await started(engine);
    const again = await world.open(next.url);
    const other = { error: "server_error", state: again.there!.searchParams.get("state")! };
    const failed = { cookie: again.cookie };
    await declined(await world.get(`/slack/return?${new URLSearchParams(other)}`, failed));
    const said = await engine.seen("declined", (one) => one.request === next.request);
    expect(said).toMatchObject({ why: "refused" });
  });

  it.each(["slack", "discord"])(
    "#5896: only the initiating browser and engine return a refusal once at %s",
    async (service) => {
      const key = engineKey();
      const engine = await world.engine({}, key);
      const link = await world.link(engine);
      const calls = world.slack.calls.length;
      const { value } = (await engine.call({ kind: "start", service })) as { value: ChatStarted };
      const { there, cookie } = await world.open(value.url);
      const state = there!.searchParams.get("state")!;
      const back = (state: string, cookie: string) =>
        world.get(`/${service}/return?${new URLSearchParams({ error: "access_denied", state })}`, {
          cookie,
        });
      for (const invalid of [await back(state, ""), await back(state + "x", cookie)]) {
        expect(invalid.status).toBe(410);
        expect(await invalid.text()).not.toContain("clawtrate://");
      }
      expect(engine.frames.filter(({ t }) => t === "declined")).toEqual([]);
      const finish = { kind: "finish", ...(await declined(await back(state, cookie))) };
      expect(finish.request).toBe(value.request);
      expect((await back(state, cookie)).status).toBe(410);
      expect(await (await world.engine()).call(finish)).toMatchObject({
        ok: false,
        why: "not-yours",
      });
      expect(await engine.call(finish)).toMatchObject({ ok: false, why: "declined" });
      expect(await engine.call(finish)).toMatchObject({ ok: false, why: "expired" });
      expect(world.slack.calls).toHaveLength(calls);
      expect(world.discord.calls).toEqual([]);
      expect((await world.engine({}, key)).ready.links).toEqual([link]);
    },
  );

  it("#4187: a picture from anywhere but Clawtrate's website is refused", async () => {
    const engine = await world.engine();
    const { request } = await world.signIn(engine);
    for (const picture of [
      "https://example.com/otto.png",
      "http://clawtrate.dev/otto.png",
      "https://clawtrate.dev.example.com/otto.png",
      "https://clawtrate.dev/otto.png?who=ana",
    ])
      expect(
        await engine.call({
          kind: "link",
          linkId: "link-1",
          request,
          placeId: ANA,
          face: { name: "Otto", picture },
        }),
      ).toMatchObject({ ok: false, why: "refused" });
  });

  it("#4187: a shared channel is offered once the person mentions the app there, and the first one stays", async () => {
    const engine = await world.engine();
    const { request } = await world.signIn(engine);
    await world.post(world.event(world.mention("hello", {}, "U0OTHER")));
    await world.post(world.event(world.mention("hello")));
    const seen = await engine.seen("place");
    expect(seen).toMatchObject({
      request,
      name: "",
      place: { placeId: "C0GENERAL", senderId: ANA, audience: "shared" },
    });
    await world.post(world.event(world.mention("hello", { channel: "C0LATER" })));
    await world.host.settled();
    expect(engine.deliveries).toEqual([]);
    const link = { kind: "link", linkId: "link-1", request, face: FACE };
    expect(await engine.call({ ...link, placeId: "C0LATER" })).toMatchObject({ ok: false });
    expect(await engine.call({ ...link, placeId: "C0GENERAL" })).toMatchObject({ ok: true });
    await world.post(world.event(world.mention("now it starts")));
    expect(await engine.seen("event")).toMatchObject({ kind: "message", text: "now it starts" });
  });

  it("#4187: the engine hears once that a later mention was ignored, and nothing of where it was", async () => {
    const own = engineKey();
    const engine = await world.engine({}, own);
    const { request } = await world.signIn(engine);
    const link = { kind: "link", linkId: "link-1", request, face: FACE };
    const places = () => engine.frames.filter((frame) => frame.t === "place");
    const mention = async (channel: string, user = ANA) => {
      const event = world.event(world.mention("hello", { channel }, user));
      await world.post(event);
      // Slack may send any of them again.
      await world.post(event);
      await world.host.settled();
      // Refused, and its answer comes after every frame before it.
      expect(await engine.call({ ...link, placeId: "C0LATER" })).toMatchObject({ ok: false });
    };
    await mention("C0GENERAL");
    const [first] = places();
    expect(first).toMatchObject({ request, place: { placeId: "C0GENERAL", senderId: ANA } });
    expect(first).not.toHaveProperty("later");

    await mention("C0GENERAL");
    await mention("C0LATER", "U0OTHER");
    expect(places()).toEqual([first]);

    await mention("C0LATER");
    await mention("C0LATER");
    await mention("C0THIRD");
    await mention("C0GENERAL");
    const told = { ...first, later: true };
    expect(places()).toEqual([first, told]);
    expect(JSON.stringify(engine.frames)).not.toMatch(/C0LATER|C0THIRD/);

    // An engine that was away hears it with the first place.
    const again = await world.engine({}, own);
    expect(await again.seen("place")).toEqual(told);
    expect(await again.call({ ...link, placeId: "C0GENERAL" })).toMatchObject({ ok: true });
  });

  it("#4187: a place linked from another engine moves there, and the first engine hears why", async () => {
    const own = engineKey();
    const first = await world.engine({}, own);
    await world.link(first);
    const second = await world.engine();
    await world.link(second, { linkId: "link-2" });
    expect(await first.seen("event")).toMatchObject({ kind: "removed", why: "moved" });
    await world.post(world.event(world.direct("who gets it?")));
    expect(await second.seen("event")).toMatchObject({ linkId: "link-2", text: "who gets it?" });
    expect(first.deliveries).toHaveLength(1);
  });

  it("#4187: an address Slack didn't sign is refused", async () => {
    const value = { type: "url_verification", challenge: "yes" };
    const good = await world.post(slackRequest("/slack/events", value, world.now()));
    expect([good.status, await good.text()]).toEqual([200, "yes"]);
    const forged = slackRequest("/slack/events", value, world.now(), "another secret");
    expect((await world.post(forged)).status).toBe(401);
    const stale = slackRequest("/slack/events", value, world.now() - 6 * 60_000);
    expect((await world.post(stale)).status).toBe(401);
    const changed = slackRequest("/slack/events", value, world.now());
    changed.init.body = String(changed.init.body).replace("yes", "no!");
    expect((await world.post(changed)).status).toBe(401);
  });
});
