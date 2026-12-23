// An engine's room by itself, for what no real socket shows: an installation that can't be reached,
// an answer that is lost, sockets nobody signs in on, and how often the store is read.
import { CHAT_PROTOCOL, chatSignInText } from "@clawtrate/core";
import { sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSED, FRAMES_A_DAY, SIGN_IN_MS } from "../src/engine-room.ts";
import {
  EngineRoom,
  type InstallationPort,
  type Kept,
  type Parts,
  type RoomSocket,
} from "../src/handler.ts";
import { DAY, KEEP_MS, MINUTE, sweep } from "../src/room.ts";
import { engineKey } from "./stand-ins.ts";

afterEach(() => void vi.useRealTimers());

function store(entries: [string, unknown][] = []) {
  const values = new Map(entries);
  const listed: string[] = [];
  const kept: Kept = {
    get: <T>(key: string) => values.get(key) as T | undefined,
    put: (key, value) => void values.set(key, value),
    delete: (key) => void values.delete(key),
    list: <T>(prefix: string) => {
      listed.push(prefix);
      return [...values].filter(([key]) => key.startsWith(prefix)) as [string, T][];
    },
    wakeAt: () => {},
  };
  return { values, listed, kept };
}

function createRoom(entries: [string, unknown][], port: Partial<InstallationPort>, id = "engine") {
  const { values, kept } = store(entries);
  const sockets: RoomSocket[] = [];
  const working: Promise<unknown>[] = [];
  const parts = {
    now: Date.now,
    log: () => {},
    settings: { origin: "https://chat.example.com" },
    installation: () => port,
  };
  const room = new EngineRoom(id, parts as unknown as Parts, {
    kept,
    background: (work) => void working.push(work),
    sockets: () => sockets,
  });
  const socket = (state: RoomSocket["state"] = null) => {
    const frames: { t: string; ok?: boolean }[] = [];
    const closed: number[] = [];
    const made: RoomSocket = {
      state,
      send: (text) => void frames.push(JSON.parse(String(text))),
      close: (code) => {
        closed.push(code);
        const at = sockets.indexOf(made);
        if (at >= 0) sockets.splice(at, 1);
      },
    };
    sockets.push(made);
    return { made, frames, closed };
  };
  return {
    room,
    values,
    socket,
    signed: () => socket({ id: "s", nonce: "", signed: true, at: 0 }),
    settled: () => Promise.all(working),
  };
}
const about = (values: Map<string, unknown>, linkId: string) =>
  [...values.keys()].filter((key) => key.includes(linkId));

describe("an engine's room", () => {
  it("#4187: confirms a removal only once it is gone everywhere, and sees it through without the engine", async () => {
    const told: string[] = [];
    let reached = false;
    const { room, values, signed, settled } = createRoom(
      [["link:link-1", { installationId: "slack:T0" }]],
      {
        end: async (_, linkId) => {
          if (!reached) throw new Error("away");
          told.push(linkId);
          return null;
        },
      },
    );
    const { made, frames } = signed();
    const ask = JSON.stringify({ t: "call", id: "c1", kind: "end", linkId: "link-1" });
    await room.message(made, ask);
    expect(frames.at(-1)).toMatchObject({ ok: false });
    expect(values.has("link:link-1")).toBe(false);
    reached = true;
    await room.wake();
    await settled();
    expect(told).toEqual(["link-1"]);
    expect(about(values, "link-1")).toEqual([]);
    await room.message(made, ask);
    expect(frames.at(-1)).toMatchObject({ ok: true, value: null });
  });

  it("#4187: ends a link whose answer was lost, so none is left that the engine doesn't know", async () => {
    const there = new Set<string>();
    const place = { placeId: "U0ANA", installationId: "slack:T0" };
    const request = {
      service: "slack",
      until: Date.now() + MINUTE,
      stage: "finished",
      private: place,
    };
    const { room, values, signed, settled } = createRoom([["request:secret", request]], {
      link: async ({ linkId }) => {
        there.add(linkId);
        throw new Error("the answer was lost");
      },
      end: async (_, linkId) => {
        there.delete(linkId);
        return null;
      },
    });
    const { made, frames } = signed();
    const link = {
      t: "call",
      id: "c1",
      kind: "link",
      linkId: "link-1",
      request: "engine.secret",
      placeId: "U0ANA",
      face: { name: "Otto", picture: null },
    };
    await room.message(made, JSON.stringify(link));
    expect(frames.at(-1)).toMatchObject({ ok: false, why: "refused" });
    expect(there).toEqual(new Set(["link-1"]));
    await room.wake();
    await settled();
    expect(there).toEqual(new Set());
    expect(about(values, "link-1")).toEqual([]);
  });

  it("#4187: a sign-in that Slack never ended is forgotten once its workspace is linked anew", async () => {
    const place = { placeId: "U0ANA", installationId: "slack:T0", workspaceId: "T0" };
    const until = Date.now() + MINUTE;
    const request = { service: "slack", until, stage: "finished", private: place };
    const note = (workspaceId: string) => ({
      at: Date.now(),
      now: "unrevoked",
      service: "slack",
      workspaceId,
    });
    let taken = false;
    const { room, values, signed } = createRoom(
      [
        ["request:secret", request],
        ["left:T0", note("T0")],
        ["left:T1", note("T1")],
      ],
      { link: async () => taken },
    );
    const { made, frames } = signed();
    const link = JSON.stringify({
      t: "call",
      id: "c1",
      kind: "link",
      linkId: "link-1",
      request: "engine.secret",
      placeId: "U0ANA",
      face: { name: "Otto", picture: null },
    });
    await room.message(made, link);
    expect(frames.at(-1)).toMatchObject({ ok: false });
    expect(values.has("left:T0")).toBe(true);
    taken = true;
    await room.message(made, link);
    expect(frames.at(-1)).toMatchObject({ ok: true });
    expect(values.has("left:T0")).toBe(false);
    expect(values.has("left:T1")).toBe(true);
  });

  it("#4187: sockets that never sign in are closed in time, keep nobody out and write nothing", () => {
    vi.useFakeTimers();
    const { room, values, socket } = createRoom([], {});
    const all = Array.from({ length: 6 }, () => {
      const one = socket();
      room.opened(one.made);
      vi.advanceTimersByTime(1);
      return one;
    });
    expect(all.map(({ closed }) => closed)).toEqual([[CLOSED.busy], [CLOSED.busy], [], [], [], []]);
    // The newest one is greeted, whoever holds the others.
    expect(all.at(-1)!.frames).toMatchObject([{ t: "hello" }]);
    vi.advanceTimersByTime(SIGN_IN_MS);
    expect(all.slice(2).every(({ closed }) => closed[0] === CLOSED.refused)).toBe(true);
    expect(values.size).toBe(0);
  });

  it("#4187: an engine that has signed in leaves no timer that would keep its room awake", async () => {
    vi.useFakeTimers();
    const own = engineKey();
    const { room, socket } = createRoom([], {}, own.id);
    const { made, frames, closed } = socket();
    room.opened(made);
    expect(vi.getTimerCount()).toBe(1);
    const text = chatSignInText(frames[0] as unknown as { origin: string; nonce: string });
    const signature = sign(null, Buffer.from(text), own.privateKey).toString("base64url");
    const frame = { t: "engine", protocol: CHAT_PROTOCOL, key: own.key, signature };
    await room.message(made, JSON.stringify(frame));
    expect(frames.at(-1)).toMatchObject({ t: "ready" });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2 * SIGN_IN_MS);
    expect(closed).toEqual([]);
  });
});

describe("a day's frames", () => {
  it("#4187: an engine that never stops talking is closed for the day, however slowly it does", async () => {
    vi.useFakeTimers();
    const { room, values, signed } = createRoom([], {});
    const first = signed();
    const got = JSON.stringify({ t: "got", linkId: "none", eventId: "e", result: "duplicate" });
    for (let i = 0; i < FRAMES_A_DAY; i += 1) {
      await room.message(first.made, got);
      vi.advanceTimersByTime(4_000);
    }
    expect(first.closed).toEqual([]);
    await room.message(first.made, got);
    expect(first.closed).toEqual([CLOSED.busy]);
    const second = signed();
    await room.message(second.made, got);
    expect(second.closed).toEqual([CLOSED.busy]);
    expect(values.size).toBe(0);
    vi.advanceTimersByTime(DAY);
    const third = signed();
    await room.message(third.made, got);
    expect(third.closed).toEqual([]);
  });
});

describe("what goes in time", () => {
  it("#4187: kept ids go within a day, and aren't all read each time a room wakes", () => {
    const { values, listed, kept } = store();
    const keeps = { "seen:": KEEP_MS };
    let now = 0;
    kept.put("seen:first", { at: now });
    let reads = 0;
    // Awake every minute for a day, with something new each hour.
    for (; now < 24 * 60 * MINUTE; now += MINUTE) {
      if (now % (60 * MINUTE) === 0) kept.put(`seen:${now}`, { at: now });
      sweep(kept, keeps, now);
      reads = listed.length;
    }
    expect(reads).toBeLessThan(30);
    expect(values.has("seen:first")).toBe(false);
    expect(values.has(`seen:${23 * 60 * MINUTE}`)).toBe(true);
    now += 24 * 60 * MINUTE;
    sweep(kept, keeps, now);
    expect(values.size).toBe(0);
  });
});
