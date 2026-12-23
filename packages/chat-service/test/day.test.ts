// What one person, one stranger and one engine can cost in a day. The host gives everyone together
// 100,000 written and five million read rows, and none of them may use up a fifth of either.
import type { ChatStarted } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CALLS_A_DAY, CALLS_A_MINUTE } from "../src/engine-room.ts";
import { EVENTS_A_DAY } from "../src/installation-room.ts";
import { DAY, MINUTE } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import type { StandInEngine } from "./stand-ins.ts";
import { APP, createWorld, FACE, type World } from "./world.ts";

const WRITTEN = 20_000;
const READ = 1_000_000;
/** One after the other through a whole day takes longer than a test usually may. */
const LONG = { timeout: 60_000 };

let world: World;
beforeEach(async () => void (world = await createWorld()));
afterEach(() => world.close());

/** What `work` and everything it left to delete later costs. */
const costOf = async (work: () => Promise<void>) => {
  const before = world.host.rows();
  await work();
  for (let i = 0; i < 4; i += 1) {
    world.pass(DAY);
    await world.host.tick();
    await world.host.settled();
  }
  const after = world.host.rows();
  return { written: after.written - before.written, read: after.read - before.read };
};
const later = async (ms: number) => {
  world.pass(ms);
  await world.host.tick();
  await world.host.settled();
};
const linkDiscord = async (engine: StandInEngine, person: string) => {
  const started = await engine.call({ kind: "start", service: "discord" });
  const { request, url } = (started as { value: ChatStarted }).value;
  const { there, cookie } = await world.open(url);
  world.discord.people.set("code-1", { id: person, global_name: "Bea" });
  const query = new URLSearchParams({ code: "code-1", state: there!.searchParams.get("state")! });
  const back = await world.get(`/discord/return?${query}`, { cookie });
  const code = /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
  expect(await engine.call({ kind: "finish", request, code })).toMatchObject({ ok: true });
  const link = { kind: "link", linkId: "link-1", request, placeId: person, face: FACE };
  expect(await engine.call(link)).toMatchObject({ ok: true });
};
/** A day's messages, evenly spread over a little less than a day. */
const STEP = DAY / (EVENTS_A_DAY + 20);

describe("one day", () => {
  it(
    "#4187: a person's day in Slack ends with one plain line, and leaves enough for everyone",
    LONG,
    async () => {
      const engine = await world.engine({ got: () => "waiting" });
      await world.link(engine);
      const said = () => world.slack.calls.filter(({ body }) => body.text === LINES.today());
      // The most a message can cost: in a thread of its own, with ten files.
      const message = (i: number) =>
        world.direct("look", {
          subtype: "file_share",
          thread_ts: `${1_600_000_000 + i}.000100`,
          files: Array.from({ length: 10 }, (_, n) => ({ id: `F${i}X${n}`, name: "a", size: 1 })),
        });
      const cost = await costOf(async () => {
        for (let i = 0; i < EVENTS_A_DAY; i += 1) {
          await world.post(world.event(message(i)));
          await later(STEP);
        }
        expect(engine.deliveries).toHaveLength(EVENTS_A_DAY);
        expect(said()).toHaveLength(0);
        const last = message(EVENTS_A_DAY);
        await world.post(world.event(last));
        await world.host.settled();
        const before = world.host.rows().written;
        for (let i = 1; i < 10; i += 1) await world.post(world.event(message(EVENTS_A_DAY + i)));
        await world.host.settled();
        expect(world.host.rows().written).toBe(before);
        expect(engine.deliveries).toHaveLength(EVENTS_A_DAY);
        expect(said()).toHaveLength(1);
        // Stop always gets through.
        const stop = { type: "agent_session_stopped", channel: last.channel, user: last.user };
        await world.post(world.event({ ...stop, thread_ts: last.ts }));
        await world.host.settled();
        expect(engine.deliveries.at(-1)).toMatchObject({ kind: "stop" });
      });
      expect(cost.written).toBeLessThan(WRITTEN);
      expect(cost.read).toBeLessThan(READ);
      await world.post(world.event(world.direct("a new day")));
      await world.host.settled();
      expect(engine.deliveries.at(-1)).toMatchObject({ text: "a new day" });
    },
  );

  it(
    "#4187: a person's day in Discord ends with a plain line, and leaves enough for everyone",
    LONG,
    async () => {
      const engine = await world.engine({ got: () => "waiting" });
      const person = "800000000000000001";
      await linkDiscord(engine, person);
      const ask = async (i: number) => {
        const attachments = Array.from({ length: 10 }, (_, n) => ({
          id: `4${String(i * 10 + n).padStart(17, "0")}`,
          filename: "a",
          size: 1,
          url: "https://cdn.discordapp.com/attachments/1/2/a",
        }));
        const message = { author: { id: person }, content: "look", attachments };
        const { path, init } = world.discord.request(
          "/discord/interactions",
          {
            id: `7${String(i).padStart(17, "0")}`,
            application_id: APP,
            type: 2,
            token: `token-${i}`,
            channel_id: "600000000000000001",
            user: { id: person },
            data: {
              type: 3,
              name: "Ask my bot",
              target_id: "9",
              resolved: { messages: { 9: message } },
            },
          },
          world.now(),
        );
        const answer = await world.post({ path, init });
        return ((await answer.json()) as { data: { content?: string } }).data.content;
      };
      const cost = await costOf(async () => {
        for (let i = 0; i < EVENTS_A_DAY; i += 1) {
          expect(await ask(i)).toBeUndefined();
          await later(STEP);
        }
        const before = world.host.rows().written;
        expect(await ask(EVENTS_A_DAY)).toBe(LINES.today());
        expect(await ask(EVENTS_A_DAY + 1)).toBe(LINES.today());
        expect(world.host.rows().written).toBe(before);
        expect(engine.deliveries).toHaveLength(EVENTS_A_DAY);
      });
      expect(cost.written).toBeLessThan(WRITTEN);
      expect(cost.read).toBeLessThan(READ);
      expect(await ask(EVENTS_A_DAY + 2)).toBeUndefined();
    },
  );

  it("#4187: someone with no link costs one line an hour, however much they write", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await world.post(world.event(world.mention("hello?", {}, "U0OTHER")));
    await world.host.settled();
    const { written } = world.host.rows();
    for (let i = 0; i < 50; i += 1) {
      const thread_ts = `${1_600_000_000 + i}.000100`;
      await world.post(world.event(world.mention("hello?", { thread_ts }, "U0OTHER")));
      await world.post(world.event(world.direct("hello?", {}, "U0OTHER")));
    }
    await world.host.settled();
    expect(world.host.rows().written).toBe(written);
    expect(world.slack.calls.filter(({ body }) => body.text === LINES.notLinked())).toHaveLength(1);
  });

  it(
    "#4187: an engine's day of calls ends, its person hears so once, and enough is left for everyone",
    LONG,
    async () => {
      const engine = await world.engine();
      await world.link(engine);
      await world.post(world.event(world.direct("begin")));
      await engine.seen("event");
      const send = (i: number) =>
        engine.call({
          kind: "send",
          sendId: world.sendId(),
          linkId: "link-1",
          threadId: `${1_600_000_000 + i}.000100`,
          at: world.now(),
          what: { as: "post", text: "an answer" },
        });
      const outcomes = new Map<unknown, number>();
      const said = () => world.slack.calls.filter(({ body }) => body.text === LINES.today());
      const cost = await costOf(async () => {
        for (let i = 0; i < CALLS_A_DAY; i += CALLS_A_MINUTE / 2) {
          const sent = Array.from({ length: CALLS_A_MINUTE / 2 }, (_, n) => send(i + n));
          for (const answer of await Promise.all(sent)) {
            const { outcome } = (answer as { value: { outcome: string } }).value;
            outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
          }
          await later(MINUTE);
        }
        // Linking was one call of the day.
        expect(outcomes.get("posted")).toBe(CALLS_A_DAY - 1);
        expect(await send(CALLS_A_DAY + 100)).toMatchObject({
          value: { outcome: "failed", why: "slow-down" },
        });
        const { length } = engine.deliveries;
        await world.post(world.event(world.direct("and now?")));
        await world.post(world.event(world.direct("and now?")));
        await world.host.settled();
        expect(engine.deliveries).toHaveLength(length);
        expect(said()).toHaveLength(1);
        // Ending the link is never refused.
        expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
      });
      expect(cost.written).toBeLessThan(WRITTEN);
      expect(cost.read).toBeLessThan(READ);
    },
  );
});
