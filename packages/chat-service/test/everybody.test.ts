// Everybody's day together: how it is counted, and what a person sees once it is used up.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ASK_MS, Awake, DAY_REQUESTS, DayMeter, DayRoom, FULL_AT } from "../src/day.ts";
import { DAY, MINUTE, type Kept } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import { createWorld, type World } from "./world.ts";

const NEARLY = FULL_AT * DAY_REQUESTS;

function dayRoom(now: () => number, requests = DAY_REQUESTS) {
  const values = new Map<string, unknown>();
  const kept = {
    get: (key: string) => structuredClone(values.get(key)),
    put: (key: string, value: unknown) => void values.set(key, value),
  } as unknown as Kept;
  const room = new DayRoom(requests, now, kept);
  let asked = 0;
  const port = {
    report: (used: Parameters<DayRoom["report"]>[0]) => ((asked += 1), room.report(used)),
    full: () => ((asked += 1), room.full()),
  };
  const today = () => values.get("today") as { worker: number; rooms: number };
  return { room, port, today, values, asked: () => asked };
}
/** The same numbers each time. */
function numbers() {
  let seed = 7;
  return () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
}

describe("the count of a day", () => {
  it("#6381: a missing daily count starts at zero and the others keep their totals", async () => {
    const { room, today, values } = dayRoom(() => 0);
    values.set("today", { day: 0, worker: 7, written: Number.NaN });
    expect(await room.full()).toBe(false);
    expect(await room.report({ awake: NEARLY })).toBe(true);
    expect(today()).toEqual({ day: 0, worker: 7, rooms: 0, awake: NEARLY, written: 0, read: 0 });
  });

  it("#4187: is about right, however soon each instance goes, and costs little itself", async () => {
    for (const life of [1, 7, 90, 5_000]) {
      const { port, today, asked } = dayRoom(() => 0);
      const random = numbers();
      for (let done = 0; done < NEARLY; done += life) {
        const meter = new DayMeter(DAY_REQUESTS, () => 0, port, random);
        for (let i = 0; i < life; i += 1) {
          meter.count("worker");
          await meter.report();
        }
      }
      expect(Math.abs(today().worker / NEARLY - 1), `${life}`).toBeLessThan(0.08);
      expect(asked(), `${life}`).toBeLessThan(DAY_REQUESTS / 50);
    }
  });

  it("#4187: is asked for once in a while, and a used up day ends at midnight", async () => {
    let now = 3 * DAY + MINUTE;
    const { room, port, asked } = dayRoom(() => now);
    const meter = new DayMeter(
      DAY_REQUESTS,
      () => now,
      port,
      () => 0,
    );
    for (let i = 0; i < 50; i += 1) expect(await meter.full()).toBe(false);
    expect(asked()).toBe(1);
    await room.report({ written: NEARLY - 1 });
    now += ASK_MS;
    expect(await meter.full()).toBe(false);
    await room.report({ written: 1 });
    now += ASK_MS;
    for (let i = 0; i < 50; i += 1, now += MINUTE) expect(await meter.full()).toBe(true);
    expect(asked()).toBe(3);
    now = 4 * DAY;
    expect(await meter.full()).toBe(false);
  });

  it("#5896: a check or report sent before midnight counts only for that day", async () => {
    for (const check of ["full", "report"] as const) {
      let now = 4 * DAY - 1;
      const { room, port, asked } = dayRoom(() => now);
      const meter = new DayMeter(
        DAY_REQUESTS,
        () => now,
        port,
        () => 0,
      );
      await room.report({ written: NEARLY });
      meter.count("worker", 100);
      const pending = meter[check]();
      expect(asked()).toBe(1);
      now += 1;
      expect(await pending).toBe(check === "full" ? true : undefined);
      expect(await meter.full()).toBe(false);
      expect(await meter.full()).toBe(false);
      expect(asked()).toBe(2);
    }
  });

  it("#5896: today's answer stays when yesterday's comes last", async () => {
    let now = 4 * DAY - 1;
    const { port, asked } = dayRoom(() => now);
    const late = Promise.withResolvers<boolean>();
    const meter = new DayMeter(DAY_REQUESTS, () => now, {
      ...port,
      full: () => (now < 4 * DAY ? late.promise : port.full()),
    });
    const old = meter.full();
    now += 1;
    expect(await meter.full()).toBe(false);
    late.resolve(true);
    expect(await old).toBe(true);
    expect(await meter.full()).toBe(false);
    expect(asked()).toBe(1);
  });

  it("#4187: any of what the host counts can use the day up, and a larger plan is one number", async () => {
    const all = [{ worker: NEARLY }, { rooms: NEARLY }, { awake: NEARLY }, { read: 50 * NEARLY }];
    for (const used of all) {
      expect(await dayRoom(() => 0).room.report(used)).toBe(true);
      expect(await dayRoom(() => 0, 10 * DAY_REQUESTS).room.report(used)).toBe(false);
    }
  });

  it("#5847: the time a room is awake counts once, however much goes on there", async () => {
    let now = 0;
    let seconds = 0;
    const awake = new Awake(
      () => now,
      (more) => void (seconds += more),
    );
    const ends: (() => void)[] = [];
    const work = () => awake.during(() => new Promise<void>((resolve) => void ends.push(resolve)));
    const [first, second] = [work(), work()];
    now += 3_000;
    ends[0]!();
    await first;
    // Told as it goes on, so a room that never rests is counted too.
    expect(seconds).toBe(3);
    now += 4_000;
    ends[1]!();
    await second;
    now += 60_000;
    await expect(awake.during(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    const stop = awake.after(60_000, () => {});
    now += 5_000;
    stop();
    await Promise.resolve();
    now += 60_000;
    expect(seconds).toBe(12);
  });

  it("#4187: a count that can't be reached stops nothing", async () => {
    const away = () => Promise.reject(new Error("away"));
    const meter = new DayMeter(
      DAY_REQUESTS,
      () => 0,
      { report: away, full: away },
      () => 1,
    );
    expect(await meter.full()).toBe(false);
    await expect(meter.report()).resolves.toBeUndefined();
  });
});

describe("once everybody's day is used up", () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld();
    // Early in a day of the host's, so that none of these runs into the next one.
    world.pass(DAY - (world.now() % DAY) + MINUTE);
  });
  afterEach(() => world.close());
  const useUp = async () => {
    await world.host.day.report({ written: NEARLY });
    world.pass(ASK_MS);
  };

  it("#4187: Slack says so once an hour to each person, nothing new starts, and what runs gets its answer", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await world.link(engine, { user: "U0BEN", linkId: "link-2" });
    const running = world.direct("before");
    await world.post(world.event(running));
    await engine.seen("event");
    await useUp();
    const said = () => world.slack.calls.filter(({ body }) => body.text === LINES.full("Slack"));
    const ask = async () => {
      for (const user of ["U0ANA", "U0ANA", "U0BEN", "U0BEN"])
        await world.post(world.event(world.direct("and now?", {}, user)));
      await world.host.settled();
      return said().map(({ body }) => body.channel);
    };
    expect(await ask()).toEqual(["D0ANA", "D0BEN"]);
    world.pass(61 * MINUTE);
    expect(await ask()).toEqual(["D0ANA", "D0BEN", "D0ANA", "D0BEN"]);
    expect(engine.deliveries).toHaveLength(1);
    const send = {
      kind: "send",
      sendId: "send-1",
      linkId: "link-1",
      threadId: running.ts,
      at: world.now(),
      what: { as: "post", text: "the answer" },
    };
    expect(await engine.call(send)).toMatchObject({ value: { outcome: "posted" } });
    const stop = { type: "agent_session_stopped", channel: "D0ANA", user: "U0ANA" };
    await world.post(world.event({ ...stop, thread_ts: running.ts }));
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ kind: "stop" });
    expect(await engine.call({ kind: "end", linkId: "link-2" })).toMatchObject({ ok: true });
    // A new day of the host's.
    world.pass(DAY);
    await world.post(world.event(world.direct("good morning")));
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ text: "good morning" });
  });

  it("#5847: moving the clock on while a room is at work uses nothing up", async () => {
    const engine = await world.engine();
    await world.link(engine);
    const release = world.slack.hold("agents.sessions.setStatus");
    await world.post(world.event(world.direct("before")));
    await engine.seen("event");
    world.pass(3 * DAY);
    release();
    await world.host.settled();
    await world.post(world.event(world.direct("and now?")));
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ text: "and now?" });
  });

  it("#4187: Post on a card still counts, and 'Start a new chat' is told so", async () => {
    const engine = await world.engine();
    await world.link(engine);
    await useUp();
    const press = (action: string) =>
      world.post(
        world.slackAction({
          type: "block_actions",
          channel: { id: "D0ANA" },
          response_url: "https://hooks.slack.com/actions/T0/2/press",
          actions: [{ action_id: action, value: "link-1 card-1", action_ts: world.stamp() }],
        }),
      );
    await press("post");
    await press("new-chat");
    await world.host.settled();
    expect(engine.deliveries).toMatchObject([{ kind: "press", press: "post" }]);
    expect(world.slack.of("respond").map(({ body }) => body.text)).toEqual([LINES.full("Slack")]);
  });

  it("#4187: Discord says so to every command, and a press on a card still counts", async () => {
    const person = "800000000000000001";
    const engine = await world.engine();
    await world.linkDiscord(engine, person);
    await useUp();
    const ask = {
      type: 1,
      name: "ask",
      options: [{ type: 3, name: "question", value: "and now?" }],
    };
    const line = { type: 4, data: { content: LINES.full("Discord") } };
    expect(await world.discordCommand(person, ask)).toMatchObject(line);
    expect(await world.discordCommand(person, ask)).toMatchObject(line);
    const press = (name: string) =>
      world.discordCommand(person, { component_type: 2, custom_id: `${name} card-1` }, { type: 3 });
    expect(await press("new-chat")).toMatchObject(line);
    expect(await press("post")).toMatchObject({ type: 6 });
    await world.host.settled();
    expect(engine.deliveries).toMatchObject([{ kind: "press", press: "post" }]);
  });
});
