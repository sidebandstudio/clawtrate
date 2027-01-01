// A question that waits up to two minutes for its computer (#5721): an engine's room by itself, on
// a clock that only the test moves. What a person reads of it is in `chat-both-ends.ts`.
import {
  CHAT_GOT_MS,
  CHAT_PROTOCOL,
  chatSignInText,
  type ChatDelivery,
  type ChatFromService,
  type ChatSend,
} from "@clawtrate/core";
import { sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CALLS_A_DAY,
  CLOSED,
  HELD_A_DAY,
  MAX_HELD,
  MAX_OPEN_DELIVERIES,
  SAY_MS,
  SIGN_IN_MS,
} from "../src/engine-room.ts";
import { Awake, EngineRoom, type Kept, type Parts, type RoomSocket } from "../src/handler.ts";
import { DAY, HOLD_MS, type Delivered, type HeldRun, type InstallationPort } from "../src/room.ts";
import { engineKey } from "./stand-ins.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ORIGIN = "https://chat.example.com";
const SECOND = 1_000;

/** One room with its links. `kept` is what the store of an earlier one had. */
function createRoom(kept = new Map<string, unknown>(), more: Partial<InstallationPort> = {}) {
  const own = engineKey();
  for (const linkId of ["link-1", "link-2", "link-3", "link-4"])
    kept.set(`link:${linkId}`, { installationId: "slack:T0" });
  let written = 0;
  let wake = Infinity;
  const store: Kept = {
    get: <T>(key: string) => structuredClone(kept.get(key)) as T | undefined,
    put: (key, value) => void ((written += 1), kept.set(key, structuredClone(value))),
    delete: (key) => void ((written += 1), kept.delete(key)),
    list: <T>(prefix: string) =>
      [...kept].filter(([key]) => key.startsWith(prefix)) as [string, T][],
    wakeAt: (time) => void ((written += 1), (wake = time)),
  };
  const sockets: RoomSocket[] = [];
  /** What the installation was told to show, in its order. */
  const told: [string, Delivered][] = [];
  const port: Partial<InstallationPort> = {
    held: async (_: string, run: HeldRun, now: Delivered) => void told.push([run.eventId, now]),
    away: async () => {},
    send: async () => ({ outcome: "posted" }),
    gone: async () => null,
    ...more,
  };
  const parts = {
    now: Date.now,
    log: () => {},
    settings: { origin: ORIGIN },
    installation: () => port,
  };
  let seconds = 0;
  const awake = new Awake(Date.now, (more) => void (seconds += more));
  const room = new EngineRoom(own.id, parts as unknown as Parts, {
    kept: store,
    background: () => {},
    after: (ms, then) => awake.after(ms, then),
    sockets: () => sockets,
  });
  /** The computer connects. `got`: what its engine says to each delivery. */
  const connects = async (got: (one: ChatDelivery) => string | null = () => "running") => {
    const events: string[] = [];
    const frames: ChatFromService[] = [];
    const closed: number[] = [];
    const say = (frame: object) => room.message(socket, JSON.stringify(frame));
    const socket: RoomSocket = {
      state: null,
      send(text) {
        const frame = JSON.parse(String(text)) as ChatFromService;
        frames.push(frame);
        if (frame.t === "here") void Promise.resolve().then(() => say({ t: "here" }));
        if (frame.t !== "event") return;
        events.push(frame.eventId);
        const { eventId, linkId } = frame;
        const result = got(frame);
        if (result) void Promise.resolve().then(() => say({ t: "got", linkId, eventId, result }));
      },
      close: (code) => (closed.push(code), cut()),
    };
    const cut = () => {
      const at = sockets.indexOf(socket);
      if (at < 0) return;
      sockets.splice(at, 1);
      room.closed(socket);
    };
    sockets.push(socket);
    room.opened(socket);
    const hello = frames[0] as Extract<ChatFromService, { t: "hello" }>;
    const signature = sign(null, Buffer.from(chatSignInText(hello)), own.privateKey);
    await say({
      t: "engine",
      protocol: CHAT_PROTOCOL,
      key: own.key,
      signature: signature.toString("base64url"),
    });
    await passes(0);
    return { closed, cut, events, frames, say };
  };
  /** Time passes, and the host wakes the room when it asked to be. */
  const passes = async (ms: number) => {
    const end = Date.now() + ms;
    while (wake <= end) {
      await vi.advanceTimersByTimeAsync(Math.max(0, wake - Date.now()));
      wake = Infinity;
      await room.wake();
    }
    await vi.advanceTimersByTimeAsync(end - Date.now());
  };
  return { awake: () => seconds, connects, kept, passes, room, told, written: () => written };
}

const question = (eventId: string, more: object = {}) =>
  ({
    t: "event",
    kind: "message",
    service: "slack",
    audience: "private",
    linkId: "link-1",
    senderId: "U0ANA",
    eventId,
    threadId: "1",
    sentAt: Date.now(),
    text: "canary-7f3a question",
    files: [{ id: "F1", name: "canary-7f3a.pdf" }],
    ...more,
  }) as unknown as ChatDelivery;

describe("a question whose computer can't be reached", () => {
  it.each([1, 9, 119])(
    "#5721: is handed to the engine that is there after %i seconds, once",
    async (seconds) => {
      const { connects, kept, passes, room, told } = createRoom();
      expect(await room.deliver(question("e1"))).toBe("held");
      await passes(seconds * SECOND);
      const { cut, events } = await connects();
      expect(events).toEqual(["e1"]);
      // Nothing is said of one that had its sign, unless its person read that it waits.
      const lines: Delivered[] = seconds < 10 ? [] : ["held", "running"];
      expect(told).toEqual(lines.map((now) => ["e1", now]));
      cut();
      expect((await connects()).events).toEqual([]);
      expect(kept.has("held")).toBe(false);
      await passes(5 * HOLD_MS);
      expect(told).toEqual(lines.map((now) => ["e1", now]));
    },
  );

  it("#5721: is over after two minutes, and an engine that is there after 121 seconds never has it", async () => {
    const { connects, kept, passes, room, told } = createRoom();
    await room.deliver(question("e1"));
    await passes(121 * SECOND);
    expect(told).toEqual([
      ["e1", "held"],
      ["e1", "away"],
    ]);
    expect((await connects()).events).toEqual([]);
    expect([...kept.keys()].filter((key) => key.startsWith("held"))).toEqual([]);
    await passes(5 * HOLD_MS);
    expect(told).toHaveLength(2);
  });

  it.each(["direct", "mention"])(
    "#6435: that Discord's listener brought late waits only for what is left of its two minutes (%s)",
    async (unsigned) => {
      const { connects, kept, passes, room, told } = createRoom();
      const written = (eventId: string, seconds: number) => {
        const sentAt = Date.now() - seconds * SECOND;
        return question(eventId, { service: "discord", unsigned, threadId: eventId, sentAt });
      };
      expect(await room.deliver(written("e1", 90))).toBe("held");
      // The ten seconds until its person reads that it waits are over as well.
      await passes(0);
      expect(told).toEqual([["e1", "held"]]);
      await passes(30 * SECOND - 1);
      expect(told).toHaveLength(1);
      await passes(1);
      expect(told.at(-1)).toEqual(["e1", "away"]);
      expect(await room.deliver(written("e2", 120))).toBe("away");
      expect(kept.has("held")).toBe(false);
      // A clock of Discord's that is ahead gives it no more than two minutes from now.
      expect(await room.deliver(written("e3", -60))).toBe("held");
      await passes(HOLD_MS);
      expect(told.at(-1)).toEqual(["e3", "away"]);
      expect((await connects()).events).toEqual([]);
    },
  );

  it("#5721: isn't handed over after two minutes by a room whose alarm is late", async () => {
    const { connects, room, told } = createRoom();
    await room.deliver(question("e1"));
    await vi.advanceTimersByTimeAsync(HOLD_MS + SECOND);
    expect((await connects()).events).toEqual([]);
    expect(told).toEqual([["e1", "away"]]);
  });

  it("#5721: is said to wait after ten seconds, and not before", async () => {
    const { passes, room, told } = createRoom();
    await room.deliver(question("e1"));
    await passes(SAY_MS - 1);
    expect(told).toEqual([]);
    await passes(1);
    expect(told).toEqual([["e1", "held"]]);
  });

  it("#5721: whose line is cut before the engine's word comes again, with the id it had, until there is one", async () => {
    const { connects, passes, room, told } = createRoom();
    const asked = room.deliver(question("e1"));
    for (let i = 0; i < 3; i += 1) {
      const { cut, events } = await connects(() => null);
      expect(events).toEqual(["e1"]);
      if (i === 0) await passes(CHAT_GOT_MS);
      cut();
    }
    expect(await asked).toBe("held");
    // It had it from one of those, and knows it by its id.
    const { cut, events } = await connects(() => "duplicate");
    expect(events).toEqual(["e1"]);
    cut();
    expect((await connects()).events).toEqual([]);
    await passes(5 * HOLD_MS);
    expect(told).toEqual([]);
  });

  it("#5721: has two minutes from when it was asked, however often it was handed over", async () => {
    const { connects, passes, room, told } = createRoom();
    await room.deliver(question("e1"));
    for (let i = 0; i < 4; i += 1) {
      await passes(25 * SECOND);
      (await connects(() => null)).cut();
    }
    await passes(20 * SECOND + CHAT_GOT_MS);
    expect(told.at(-1)).toEqual(["e1", "away"]);
    const { events, frames } = await connects();
    expect(events).toEqual([]);
    // The engine may have it from one of those, and ends it.
    expect(frames).toContainEqual({ t: "late", linkId: "link-1", eventId: "e1" });
  });

  it.each(["is over", "was forgotten"])(
    "#5721: that %s as its engine signs in is named in the first word to that, and only then by itself",
    async (why) => {
      const first = createRoom();
      const { cut } = await first.connects(() => null);
      void first.room.deliver(question("e1"));
      await first.passes(CHAT_GOT_MS);
      cut();
      if (why === "is over") await vi.advanceTimersByTimeAsync(HOLD_MS);
      const { connects } = why === "is over" ? first : createRoom(first.kept);
      const { frames } = await connects();
      const late = { linkId: "link-1", eventId: "e1" };
      expect(frames.slice(1)).toMatchObject([
        { t: "ready", late: [late] },
        { t: "late", ...late },
      ]);
    },
  );

  it.each(["the calls of its day are used up", "too many others are on their way"])(
    "#5721: goes again to an engine that may have it, also when %s",
    async (why) => {
      const { connects, kept, passes, room, told } = createRoom();
      const { cut } = await connects(() => null);
      void room.deliver(question("e1"));
      await passes(CHAT_GOT_MS);
      if (why.includes("day"))
        kept.set("today", { since: Date.now(), calls: CALLS_A_DAY, starts: 0, idle: 0 });
      else
        for (let i = 0; i < MAX_OPEN_DELIVERIES; i += 1)
          void room.deliver(question(`o${i}`, { senderId: `U${i}`, sentAt: Date.now() + 1 }));
      cut();
      const { events } = await connects(({ eventId }) => (eventId === "e1" ? "duplicate" : null));
      expect(events[0]).toBe("e1");
      expect(told).toEqual([]);
      expect(kept.has("held")).toBe(false);
    },
  );

  it.each([
    ["the calls of its day are used up", "spent"],
    ["too many others are on their way", "full"],
  ] as const)(
    "#5721: goes on saying that it waits after one more there can't, as %s",
    async (_, why) => {
      const { connects, kept, passes, room, told } = createRoom();
      await connects(() => null);
      void room.deliver(question("e1"));
      await passes(CHAT_GOT_MS);
      await passes(SAY_MS);
      expect(told).toEqual([["e1", "held"]]);
      if (why === "spent")
        kept.set("today", { since: Date.now(), calls: CALLS_A_DAY, starts: 0, idle: 0 });
      else
        for (let i = 0; i < MAX_OPEN_DELIVERIES; i += 1)
          void room.deliver(question(`o${i}`, { senderId: `U${i}`, threadId: `o${i}` }));
      expect(await room.deliver(question("e2"))).toBe("held");
      await passes(0);
      expect(told).toEqual([
        ["e1", "held"],
        ["e2", why],
        ["e1", "held"],
      ]);
      expect(kept.get("held")).toMatchObject([{ eventId: "e1" }]);
    },
  );

  it("#5721: holds up nothing else that is due while a slow answer keeps its line from standing there", async () => {
    const told: string[] = [];
    const { passes, room } = createRoom(undefined, {
      held: (_, { eventId }) => {
        told.push(eventId);
        return new Promise(() => {});
      },
    });
    await room.deliver(question("e1"));
    await passes(5 * SECOND);
    await room.deliver(question("e2", { threadId: "2" }));
    await passes(SAY_MS);
    expect(told).toEqual(["e1", "e2"]);
  });

  it("#5721: is told to its installation as its link ends, also when that couldn't be reached at first", async () => {
    const ends: string[][] = [];
    const { connects, kept, passes, room } = createRoom(undefined, {
      end: async (_, _linkId, runs) => {
        ends.push(runs.map(({ eventId }) => eventId));
        if (ends.length === 1) throw new Error("away");
        return null;
      },
    });
    const { say } = await connects(() => null);
    const reply = { token: "canary-address", until: Date.now() + HOLD_MS };
    void room.deliver(question("e1", { reply }));
    await passes(CHAT_GOT_MS);
    await say({ t: "call", id: "c1", kind: "end", linkId: "link-1" });
    expect(ends).toEqual([["e1"]]);
    expect(JSON.stringify([...kept])).not.toContain("canary");
    await passes(5 * HOLD_MS);
    expect(ends).toEqual([["e1"], ["e1"]]);
    expect(kept.has("ending:link-1")).toBe(false);
  });

  it("#5721: goes after the one asked before it, and before one asked once the computer is back", async () => {
    const { connects, passes, room } = createRoom();
    await room.deliver(question("e1"));
    await passes(5 * SECOND);
    await room.deliver(question("e2"));
    await passes(5 * SECOND);
    const back = connects();
    const { events } = await back;
    expect(await room.deliver(question("e3"))).toBe("running");
    expect(events).toEqual(["e1", "e2", "e3"]);
  });

  it("#5896: overlapping handoffs share one question and the same answer", async () => {
    const { connects, room } = createRoom();
    const { events, say } = await connects(() => null);
    const one = question("e1");
    const first = room.deliver(one);
    const again = room.deliver({ ...one });
    expect(events).toEqual(["e1"]);
    await say({ t: "got", linkId: one.linkId, eventId: one.eventId, result: "running" });
    expect(await Promise.all([first, again])).toEqual(["running", "running"]);
  });

  it("#5896: a repeated question waits once and keeps its original deadline", async () => {
    for (const back of [true, false]) {
      const { connects, kept, passes, room, told, written } = createRoom();
      const one = question("e1");
      expect(await room.deliver(one)).toBe("held");
      await passes(SAY_MS);
      const before = written();
      expect(await room.deliver({ ...one })).toBe("held");
      expect(written()).toBe(before);
      expect(kept.get("held")).toHaveLength(1);
      if (!back) await passes(HOLD_MS - SAY_MS);
      expect((await connects()).events).toEqual(back ? ["e1"] : []);
      expect(kept.has("held")).toBe(false);
      expect(told).toEqual([
        ["e1", "held"],
        ["e1", back ? "running" : "away"],
      ]);
    }
  });

  it.each(["Stop", "a new chat", "two minutes", "a deletion"])(
    "#5896: a question handed over again after %s ended its wait stays over",
    async (end) => {
      const { connects, kept, passes, room, told, written } = createRoom();
      const one = question("e1");
      expect(await room.deliver(one)).toBe("held");
      if (end === "Stop") {
        const {
          files: _,
          text: _text,
          ...stop
        } = question("e2") as unknown as Record<string, unknown>;
        await room.deliver({ ...stop, kind: "stop" } as unknown as ChatDelivery);
      }
      if (end === "a new chat")
        await room.deliver(question("e2", { text: "new chat", files: [], sentAt: one.sentAt + 1 }));
      if (end === "a deletion") await room.takeBack(one.linkId, { sentAt: one.sentAt });
      if (end === "two minutes") {
        await passes(SAY_MS);
        await passes(HOLD_MS - SAY_MS);
      }
      const now = () => [written(), told.length, kept.get("held")];
      const before = now();
      expect(await room.deliver({ ...one })).toBe("held");
      expect(now()).toEqual(before);
      expect((await connects()).events).not.toContain("e1");
    },
  );

  it("#9162: a Stop that ends only what waited here has ended something", async () => {
    const { connects, passes, room, told } = createRoom();
    const { files: _, text: __, ...stop } = question("s1") as unknown as Record<string, unknown>;
    const stops = (eventId: string) =>
      room.deliver({ ...stop, eventId, kind: "stop" } as unknown as ChatDelivery);
    // The engine is there and gives no word of the question, and knows of none to end.
    await connects((it) => (it.eventId === "e1" ? null : "duplicate"));
    const asked = room.deliver(question("e1"));
    await passes(CHAT_GOT_MS);
    expect(await asked).toBe("held");
    expect(await stops("s1")).toBe("refused");
    expect(told.at(-1)).toEqual(["e1", "ended"]);
    expect(await stops("s2")).toBe("duplicate");
  });

  it("#5896: a question the engine took keeps that answer when it is handed over again", async () => {
    const { connects, kept, room } = createRoom();
    const { events } = await connects((it) => (it.eventId === "e1" ? "running" : null));
    const one = question("e1");
    expect(await room.deliver(one)).toBe("running");
    // As many as the engine may leave without a word at once.
    for (let i = 0; i < MAX_OPEN_DELIVERIES; i += 1)
      void room.deliver(question(`open-${i}`, { threadId: `open-${i}` }));
    expect(await room.deliver(question("more", { threadId: "more" }))).toBe("full");
    expect(await room.deliver({ ...one })).toBe("running");
    expect(events.filter((id) => id === "e1")).toHaveLength(1);
    expect(kept.has("held")).toBe(false);
  });

  it("#5896: a room that forgot the words of a waiting question gives it up once", async () => {
    const first = createRoom();
    const one = question("e1");
    await first.room.deliver(one);
    const { room, kept, connects, told, written } = createRoom(first.kept);
    const before = written();
    expect(await room.deliver(one)).toBe("held");
    expect(written()).toBe(before);
    expect(kept.get("held")).toHaveLength(1);
    expect((await connects()).events).toEqual([]);
    expect(told).toEqual([["e1", "away"]]);
  });

  it("#5721: keeps its place when the engine only fell silent", async () => {
    const { connects, passes, room } = createRoom();
    const first = await connects(() => null);
    const one = room.deliver(question("e1"));
    await passes(SECOND);
    const two = room.deliver(question("e2"));
    await passes(CHAT_GOT_MS);
    expect(await Promise.all([one, two])).toEqual(["held", "held"]);
    first.cut();
    expect((await connects()).events).toEqual(["e1", "e2"]);
  });

  it.each([SECOND, 2 * CHAT_GOT_MS])(
    "#5721: keeps its place before one asked once the line was cut, with its engine's word lost (%i ms later)",
    async (ms) => {
      const { connects, passes, room } = createRoom();
      const { cut } = await connects(() => null);
      void room.deliver(question("e1"));
      await passes(SECOND);
      cut();
      await room.deliver(question("e2"));
      await passes(ms - SECOND);
      expect((await connects()).events).toEqual(["e1", "e2"]);
    },
  );

  it("#5841: goes on saying that it waits as a whole answer from before the cut is looked at", async () => {
    const sent: ChatSend["what"][] = [];
    const { connects, passes, room, told } = createRoom(undefined, {
      send: async (_, { what }) => {
        sent.push(what);
        return { outcome: "posted" };
      },
    });
    const { cut, say } = await connects();
    await room.deliver(question("e1"));
    const what = { as: "post", text: "The light is on." };
    const ids = { sendId: "s1", linkId: "link-1", threadId: "1", eventId: "e1" };
    await say({ t: "call", id: "c1", kind: "send", ...ids, at: Date.now(), last: true, what });
    await passes(0);
    cut();
    await passes(90 * SECOND);
    expect(await room.deliver(question("e2"))).toBe("held");
    await passes(20 * SECOND);
    await passes(20 * SECOND);
    expect(told).toEqual([["e2", "held"]]);
    expect(sent).toEqual([what]);
  });

  it("#5721: leaves only ids in the store, and none once it is over", async () => {
    const { kept, passes, room } = createRoom();
    const before = [...kept.keys()];
    await room.deliver(question("e1"));
    const at = Date.now();
    const ids = { linkId: "link-1", eventId: "e1", threadId: "1", at };
    expect(kept.get("held")).toEqual([ids]);
    await passes(SAY_MS);
    expect(kept.get("held")).toEqual([{ ...ids, told: true }]);
    expect(JSON.stringify([...kept])).not.toContain("canary");
    await passes(HOLD_MS);
    // How many waited today stays until that day is over.
    expect([...kept.keys()]).toEqual([...before, "today", "wake"]);
    await passes(DAY);
    expect([...kept.keys()]).toEqual(before);
  });

  it("#5847: keeps its room awake once, however many wait, and no longer than any of them does", async () => {
    const { awake, connects, passes, room } = createRoom();
    await room.deliver(question("e1"));
    await passes(30 * SECOND);
    await room.deliver(question("e2", { threadId: "2" }));
    await passes(30 * SECOND);
    expect((await connects()).events).toEqual(["e1", "e2"]);
    await passes(DAY);
    expect(awake()).toBeCloseTo(60, 1);
  });

  it.each([
    ["#5847: waits at most so often a day for one computer", undefined],
    ["#6381: is counted from zero where an older room kept no count of those", {}],
    ["#6381: is counted from zero where an older room left none that is a number", { held: null }],
  ])("%s", async (_, before) => {
    const kept = new Map<string, unknown>();
    const today = { since: Date.now(), calls: 3, starts: 2, idle: 1 };
    if (before) kept.set("today", { ...today, ...before });
    const { connects, passes, room } = createRoom(kept);
    for (let i = 0; i < HELD_A_DAY; i += 1) {
      expect(await room.deliver(question(`e${i}`))).toBe("held");
      (await connects(() => "refused")).cut();
    }
    expect(await room.deliver(question("one more"))).toBe("away");
    if (before) expect(kept.get("today")).toEqual({ ...today, held: HELD_A_DAY });
    await passes(DAY);
    expect(await room.deliver(question("the day after"))).toBe("held");
  });

  it("#5721: is said not to run by a room that forgot it, and an engine that has it ends it", async () => {
    const first = createRoom();
    const { cut } = await first.connects(() => null);
    const asked = first.room.deliver(question("e1"));
    await first.passes(CHAT_GOT_MS);
    expect(await asked).toBe("held");
    cut();
    const { connects, told } = createRoom(first.kept);
    const { events, frames } = await connects();
    expect(events).toEqual([]);
    expect(told).toEqual([["e1", "away"]]);
    expect(frames).toContainEqual({ t: "late", linkId: "link-1", eventId: "e1" });
  });

  it.each(["slack", "discord"] as const)(
    "#5896: a deletion can arrive first on %s and lasts two minutes and two seconds in this room",
    async (service) => {
      const { connects, kept, passes, room, told, written } = createRoom();
      const sentAt = Date.now() + 0.25;
      const one = question("e1", { service, sentAt });
      const deletion = service === "slack" ? { sentAt } : { eventId: "e1" };
      const before = written();
      await room.takeBack(one.linkId, deletion);
      expect(await room.deliver(one)).toBe("taken-back");
      await passes(SAY_MS);
      await passes(HOLD_MS + CHAT_GOT_MS - SAY_MS - 1);
      expect(await room.deliver(one)).toBe("taken-back");
      expect(kept.has("held")).toBe(false);
      expect(written()).toBe(before);
      expect(told).toEqual([]);
      const { events } = await connects();
      expect(events).toEqual([]);
      expect(await room.deliver({ ...one, linkId: "link-2" })).toBe("running");
      expect(
        await room.deliver(question("e2", { service, threadId: "2", sentAt: sentAt + 0.25 })),
      ).toBe("running");
      await passes(1);
      expect(await room.deliver(one)).toBe("running");
      expect(events).toEqual(["e1", "e2", "e1"]);
    },
  );

  it("#5896: a deleted new chat leaves the earlier question waiting", async () => {
    const { connects, room } = createRoom();
    await room.deliver(question("e1"));
    const sentAt = Date.now() + 1;
    await room.takeBack("link-1", { sentAt });
    expect(await room.deliver(question("e2", { sentAt, text: "new chat", files: [] }))).toBe(
      "taken-back",
    );
    expect((await connects()).events).toEqual(["e1"]);
  });

  it("#6548: a new chat deleted while its engine says nothing tells that the question before it is over", async () => {
    const { connects, kept, passes, room, told } = createRoom();
    await room.deliver(question("e1"));
    await passes(SAY_MS);
    expect(told).toEqual([["e1", "held"]]);
    // It has the question, and says no more.
    const { events } = await connects(() => null);
    const sentAt = Date.now() + 1;
    const reset = room.deliver(question("e2", { sentAt, text: "new chat", files: [] }));
    await room.takeBack("link-1", { sentAt });
    await passes(CHAT_GOT_MS);
    expect(await reset).toBe("taken-back");
    expect(events).toEqual(["e1", "e2"]);
    expect(kept.has("held")).toBe(false);
    await passes(0);
    expect(told.slice(1)).toEqual([["e1", "ended"]]);
  });

  it("#5896: a deletion during handoff keeps the question out of the waiting list", async () => {
    const { room, kept } = createRoom();
    const one = question("e1");
    const result = room.deliver(one);
    await room.takeBack(one.linkId, { sentAt: one.sentAt });
    expect(await result).toBe("taken-back");
    expect(kept.has("held")).toBe(false);
  });

  it("#5721: is over once it is deleted, and only that one", async () => {
    const { connects, room, told } = createRoom();
    const [first, second] = [question("e1"), question("e2", { sentAt: Date.now() + 1 })];
    await room.deliver(first);
    await room.deliver(second);
    await room.takeBack("link-2", { eventId: "e1" });
    await room.takeBack("link-1", { eventId: "e1" });
    expect(told[0]).toEqual(["e1", "taken-back"]);
    expect((await connects()).events).toEqual(["e2"]);
    // What its engine has runs on, as ever.
    await room.takeBack("link-1", { sentAt: second.sentAt });
    expect(told.map(([, now]) => now)).not.toContain("ended");
    expect(told.filter(([, now]) => now === "taken-back")).toHaveLength(1);
  });

  it("#5895: a mention before new chat keeps both questions waiting in that thread", async () => {
    const { connects, room } = createRoom();
    await room.deliver(question("e1", { sentAt: Date.now() - 1 }));
    await room.deliver(question("e2", { text: "<@U0SAM> new chat", files: [] }));
    expect((await connects()).events).toEqual(["e1", "e2"]);
  });

  it.each(["slack", "discord"] as const)(
    "#5896: new chat ends only questions sent earlier in that chat on %s",
    async (service) => {
      const { connects, passes, room, told } = createRoom();
      const sentAt = Date.now();
      const threadId = service === "discord" ? "2" : "1";
      await room.deliver(question("later", { service, threadId, sentAt: sentAt + 1 }));
      await passes(SAY_MS);
      expect(told).toContainEqual(["later", "held"]);
      await passes(SECOND);
      await room.deliver(question("earlier", { service, threadId, sentAt: sentAt - 1 }));
      await room.deliver(question("tied", { service, threadId, sentAt }));
      await room.deliver(question("other", { service, linkId: "link-2", sentAt: sentAt - 2 }));
      if (service === "slack")
        await room.deliver(question("beside", { service, threadId: "2", sentAt: sentAt - 3 }));
      const reset = question("reset", { service, sentAt, text: "new chat", files: [] });
      expect(await room.deliver(reset)).toBe("held");
      const { events } = await connects((one) =>
        one.eventId === "reset" ? "duplicate" : "running",
      );
      expect(events).toEqual([
        ...(service === "slack" ? ["beside"] : []),
        "other",
        "tied",
        "reset",
        "later",
      ]);
    },
  );

  it("#9164: new chat in Slack's direct messages ends each earlier question there, in any thread", async () => {
    const { connects, passes, room, told } = createRoom();
    const sentAt = Date.now();
    await room.deliver(question("earlier", { direct: true, threadId: "2", sentAt: sentAt - 2 }));
    await room.deliver(question("elsewhere", { threadId: "3", sentAt: sentAt - 1 }));
    await room.deliver(question("later", { direct: true, threadId: "4", sentAt: sentAt + 1 }));
    const reset = { direct: true, threadId: "5", sentAt, text: "new chat", files: [] };
    await room.deliver(question("reset", reset));
    await passes(0);
    expect(told).toContainEqual(["earlier", "ended"]);
    const { events } = await connects();
    expect(events.toSorted()).toEqual(["elsewhere", "later", "reset"]);
  });

  it("#5721: is over with a Stop or a new chat in its own chat, and in no other", async () => {
    for (const [what, more] of [
      ["stop", { kind: "stop", text: undefined, files: undefined }],
      ["new chat", { text: "new chat", files: [] }],
      ["press", { kind: "press", press: "new-chat", card: "c1", text: undefined }],
    ] as const) {
      const { connects, room } = createRoom();
      await room.deliver(question("e1"));
      await room.deliver(question("e2", { threadId: "2" }));
      const last = question("e3", { ...more, sentAt: Date.now() + (what === "stop" ? -1 : 1) });
      const {
        files: _,
        text: _text,
        ...bare
      } = last as unknown as {
        files?: unknown;
        text?: unknown;
      };
      await room.deliver((what === "new chat" ? last : bare) as ChatDelivery);
      const { events } = await connects();
      expect(events, what).toEqual(what === "new chat" ? ["e2", "e3"] : ["e2"]);
    }
  });

  it("#5721: is over with its link, whose installation is told what waited", async () => {
    const { connects, kept, room } = createRoom();
    await room.deliver(question("e1"));
    const over = await room.ended({
      t: "event",
      kind: "removed",
      why: "moved",
      linkId: "link-1",
    } as unknown as Parameters<EngineRoom["ended"]>[0]);
    expect(over).toMatchObject([{ eventId: "e1", threadId: "1" }]);
    expect(kept.has("held")).toBe(false);
    expect((await connects()).events).not.toContain("e1");
  });

  it("#5721: waits beside a few others of its person and in its room, and no more", async () => {
    const { room } = createRoom();
    const asks = async (linkId: string, senderId: string, count: number) => {
      const said: Delivered[] = [];
      for (let i = 0; i < count; i += 1) {
        const id = `${linkId}-${senderId}-${i}`;
        said.push(await room.deliver(question(id, { linkId, senderId, threadId: id })));
      }
      return said;
    };
    const { person, room: all } = MAX_HELD;
    // One place can have them all.
    expect(await asks("link-1", "U1", person)).toEqual(Array(person).fill("held"));
    expect(await asks("link-2", "U1", 1)).toEqual(["away"]);
    // Another one, with room for one more in their own count.
    expect(await asks("link-3", "U2", person - 1)).toEqual(Array(person - 1).fill("held"));
    const rest = all - 2 * person + 1;
    expect(await asks("link-4", "U3", rest + 1)).toEqual([...Array(rest).fill("held"), "away"]);
  });

  it("#5841: doesn't wait when that is one more in its chat than the engine takes, with what runs there", async () => {
    const { connects, room } = createRoom();
    const { cut } = await connects();
    expect(await room.deliver(question("runs"))).toBe("running");
    cut();
    const said: Delivered[] = [];
    for (let i = 1; i <= MAX_HELD.person; i += 1)
      said.push(await room.deliver(question(`e${i}`, { threadId: `${i}` })));
    expect(said).toEqual([...Array(MAX_HELD.person - 1).fill("held"), "away"]);
    // Nothing runs in this one.
    expect(await room.deliver(question("e9", { linkId: "link-2" }))).toBe("held");
  });

  it("#5721: keeps its room awake for its two minutes and no longer, one timer for all that wait", async () => {
    const { passes, room } = createRoom();
    await room.deliver(question("e1"));
    await room.deliver(question("e2"));
    await room.deliver(question("e3", { linkId: "link-2" }));
    expect(vi.getTimerCount()).toBe(1);
    await passes(HOLD_MS - SECOND);
    expect(vi.getTimerCount()).toBe(1);
    await passes(SECOND);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#5721: leaves the room to rest as soon as its engine has it", async () => {
    const { connects, room } = createRoom();
    await room.deliver(question("e1"));
    await connects();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#5721: without a file costs nothing more in the store for each time it is handed over", async () => {
    const { connects, passes, room, written } = createRoom();
    await room.deliver(question("e1"));
    await passes(SAY_MS);
    (await connects(() => null)).cut();
    const before = written();
    for (let i = 0; i < 3; i += 1) (await connects(() => null)).cut();
    expect(written()).toBe(before);
  });
});

describe("a link that is over at its installation, whose word of that never came", () => {
  type Gone = Awaited<ReturnType<InstallationPort["gone"]>>;
  /** A room whose installation says that as the test does, and which links it was asked about. */
  const asking = (gone: (linkId: string) => Gone | Promise<Gone>) => {
    const asked: string[] = [];
    const room = createRoom(new Map(), {
      gone: async (_, linkId) => (asked.push(linkId), gone(linkId)),
    });
    return { ...room, asked };
  };

  it("#6381: takes with it what waited, and the rest is handed over in its order", async () => {
    const { asked, connects, kept, passes, room, told } = asking((linkId) =>
      linkId === "link-1" ? { why: "app-removed" } : linkId === "link-3" ? {} : null,
    );
    for (const [i, linkId] of ["link-1", "link-2", "link-3", "link-2"].entries()) {
      expect(await room.deliver(question(`e${i}`, { linkId }))).toBe("held");
      await passes(1);
    }
    const { cut, events, frames } = await connects();
    expect(asked).toEqual(["link-1", "link-2", "link-3"]);
    expect(events).toEqual(["e1", "e3"]);
    expect(frames[1]).toMatchObject({
      t: "ready",
      links: ["link-2", "link-4"],
      ended: [{ linkId: "link-1", why: "app-removed" }],
    });
    expect(kept.has("held")).toBe(false);
    cut();
    // Nothing waits, so nothing is asked.
    await connects();
    expect(asked).toHaveLength(3);
    await passes(5 * HOLD_MS);
    expect(told.filter(([, now]) => now === "away")).toEqual([]);
  });

  it("#6381: takes with it a question and a press that the line was cut with", async () => {
    let over = false;
    const { connects, room } = asking(() => (over ? { why: "moved" } : null));
    const first = await connects(() => null);
    const {
      files: _,
      text: __,
      ...press
    } = question("e2", {
      ...{ kind: "press", press: "post", card: "card-1" },
    }) as unknown as Record<string, unknown>;
    const results = [question("e1"), press as unknown as ChatDelivery].map((one) =>
      room.deliver(one),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(first.events).toEqual(["e1", "e2"]);
    first.cut();
    over = true;
    const { events, frames } = await connects();
    expect(events).toEqual([]);
    expect(frames[1]).toMatchObject({ t: "ready", links: ["link-2", "link-3", "link-4"] });
    expect(await Promise.all(results)).toEqual(["ended", "ended"]);
  });

  it("#6381: keeps back everything while an installation can't say, for two minutes at most", async () => {
    let away = true;
    const { asked, connects, room } = asking(() => {
      if (away) throw new Error("The room can't be reached.");
      return null;
    });
    await room.deliver(question("e1"));
    const { events, frames } = await connects();
    expect(frames.map(({ t }) => t)).toEqual(["hello"]);
    away = false;
    expect((await connects()).events).toEqual(["e1"]);
    expect(events).toEqual([]);
    expect(asked).toEqual(["link-1", "link-1"]);

    const second = asking(() => Promise.reject(new Error("The room can't be reached.")));
    await second.room.deliver(question("e2"));
    expect((await second.connects()).events).toEqual([]);
    await second.passes(HOLD_MS + SECOND);
    expect(second.told.at(-1)).toEqual(["e2", "away"]);
    const later = await second.connects();
    expect(later.frames[1]).toMatchObject({ t: "ready" });
    expect(later.events).toEqual([]);
  });

  it("#6381: is asked about again for what came meanwhile, and only the newest connection gets it", async () => {
    const waits: ((gone: Gone) => void)[] = [];
    const { asked, connects, room } = asking(() => new Promise((resolve) => waits.push(resolve)));
    await room.deliver(question("e1"));
    // Its signature is checked first, and that takes no time of this clock.
    const first = connects();
    await vi.waitFor(() => expect(asked).toEqual(["link-1"]));
    await room.deliver(question("e2", { linkId: "link-2" }));
    const second = connects();
    await vi.waitFor(() => expect(asked).toEqual(["link-1", "link-1", "link-2"]));
    for (const answer of waits) answer(null);
    expect((await first).events).toEqual([]);
    expect((await first).frames.map(({ t }) => t)).toEqual(["hello"]);
    expect((await second).events).toEqual(["e1", "e2"]);

    // One question more, of another link, while the first link is asked about.
    (await second).cut();
    waits.length = 0;
    await room.deliver(question("e3"));
    const third = connects();
    await vi.waitFor(() => expect(waits).toHaveLength(1));
    await room.deliver(question("e4", { linkId: "link-2" }));
    waits[0]!(null);
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    expect(asked.slice(3)).toEqual(["link-1", "link-2"]);
    waits[1]!({ why: "place-gone" });
    expect((await third).events).toEqual(["e3"]);
  });

  it("#6381: is over only with the connection that hears it, whatever an earlier one was told", async () => {
    const { promise, resolve } = Promise.withResolvers<Gone>();
    const { asked, connects, kept, room } = asking(() => promise);
    await room.deliver(question("e1"));
    const first = connects();
    await vi.waitFor(() => expect(asked).toEqual(["link-1"]));
    // Its question is deleted, so the next connection has nothing to ask about.
    await room.takeBack("link-1", { eventId: "e1" });
    const second = await connects();
    expect(second.frames[1]).toMatchObject({ t: "ready" });
    resolve({ why: "app-removed" });
    expect((await first).frames.map(({ t }) => t)).toEqual(["hello"]);
    expect(kept.has("link:link-1")).toBe(true);
    await room.ended({ linkId: "link-1", why: "app-removed" });
    expect(second.closed).toEqual([CLOSED.replaced]);
    expect((await connects()).frames[1]).toMatchObject({
      t: "ready",
      ended: [{ linkId: "link-1", why: "app-removed" }],
    });
  });

  it("#6381: is over only once every installation could say, and the engine that is there hears it", async () => {
    const { asked, connects, kept, passes, room } = asking((linkId) => {
      if (linkId === "link-2") throw new Error("The room can't be reached.");
      return { why: "app-removed" };
    });
    const first = await connects(() => null);
    void room.deliver(question("e1"));
    void room.deliver(question("e2", { linkId: "link-2" }));
    await passes(0);
    expect(first.events).toEqual(["e1", "e2"]);
    expect((await connects()).closed).toEqual([CLOSED.busy]);
    expect(asked).toEqual(["link-1", "link-2"]);
    expect(first.closed).toEqual([]);
    expect(kept.has("link:link-1")).toBe(true);
    await room.ended({ linkId: "link-1", why: "app-removed" });
    expect(first.closed).toEqual([CLOSED.replaced]);
  });

  it("#6381: says what waited for a link that moved each time it is asked, for a day", async () => {
    const { passes, room } = createRoom();
    await room.deliver(question("e1"));
    const ended = () => room.ended({ linkId: "link-1", why: "moved" });
    expect(await ended()).toMatchObject([{ eventId: "e1" }]);
    expect(await ended()).toMatchObject([{ eventId: "e1" }]);
    await passes(DAY);
    expect(await ended()).toEqual([]);
  });

  it("#6381: hands nothing to a connection that closed before the answer came", async () => {
    const { promise, resolve } = Promise.withResolvers<Gone>();
    const { asked, connects, room } = asking(() => promise);
    await room.deliver(question("e1"));
    const connecting = connects();
    await vi.waitFor(() => expect(asked).toEqual(["link-1"]));
    await vi.advanceTimersByTimeAsync(SIGN_IN_MS + 1);
    resolve(null);
    const { events, frames } = await connecting;
    expect(frames.map(({ t }) => t)).toEqual(["hello"]);
    expect(events).toEqual([]);
    expect((await connects()).events).toEqual(["e1"]);
  });
});
