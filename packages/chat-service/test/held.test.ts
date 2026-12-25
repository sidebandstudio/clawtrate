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
  HELD_A_DAY,
  HOLD_MS,
  MAX_HELD,
  MAX_OPEN_DELIVERIES,
  SAY_MS,
} from "../src/engine-room.ts";
import { Awake, EngineRoom, type Kept, type Parts, type RoomSocket } from "../src/handler.ts";
import { DAY, type Delivered, type HeldRun, type InstallationPort } from "../src/room.ts";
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
      close: () => cut(),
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
    return { cut, events, frames, say };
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

  it("#5847: waits at most so often a day for one computer", async () => {
    const { connects, passes, room } = createRoom();
    for (let i = 0; i < HELD_A_DAY; i += 1) {
      expect(await room.deliver(question(`e${i}`))).toBe("held");
      (await connects(() => "refused")).cut();
    }
    expect(await room.deliver(question("one more"))).toBe("away");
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

  it("#5721: is over with a Stop or a new chat in its own chat, and in no other", async () => {
    for (const [what, more] of [
      ["stop", { kind: "stop", text: undefined, files: undefined }],
      ["new chat", { text: "<@U0BOT> new chat", files: [] }],
      ["press", { kind: "press", press: "new-chat", card: "c1", text: undefined }],
    ] as const) {
      const { connects, room } = createRoom();
      await room.deliver(question("e1"));
      await room.deliver(question("e2", { threadId: "2" }));
      const {
        files: _,
        text: _text,
        ...bare
      } = question("e3", more) as unknown as {
        files?: unknown;
        text?: unknown;
      };
      await room.deliver((what === "new chat" ? question("e3", more) : bare) as ChatDelivery);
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
