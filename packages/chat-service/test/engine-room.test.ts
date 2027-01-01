// An engine's room by itself, for what no real socket shows: an installation that can't be reached,
// an answer that is lost, sockets nobody signs in on, and how often the store is read.
import {
  CHAT_FRAME_MAX_BYTES,
  CHAT_GOT_MS,
  CHAT_PRESS_MS,
  CHAT_PROTOCOL,
  chatSignInText,
  type ChatDelivery,
  type ChatSend,
} from "@clawtrate/core";
import { sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALLS_A_DAY,
  CALLS_KEPT,
  CLOSED,
  FRAMES_A_DAY,
  IDLE_FRAMES_A_DAY,
  MAX_LATE,
  SIGN_IN_MS,
} from "../src/engine-room.ts";
import { digest } from "../src/crypto.ts";
import {
  createInstallationRoom,
  EngineRoom,
  type InstallationPort,
  type Kept,
  type Parts,
  type RoomSocket,
} from "../src/handler.ts";
import { DAY, HOLD_MS, KEEP_MS, MINUTE, sweep } from "../src/room.ts";
import { engineKey, type EngineKey } from "./stand-ins.ts";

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

function createRoom(
  entries: [string, unknown][],
  port: Partial<InstallationPort>,
  id = "engine",
  seal?: Pick<Parts["seal"], "open">,
) {
  const { values, kept } = store(entries);
  const sockets: RoomSocket[] = [];
  const working: Promise<unknown>[] = [];
  const parts = {
    now: Date.now,
    log: () => {},
    settings: { origin: "https://chat.example.com" },
    seal,
    installation: () => ({ gone: async () => null, ...port }),
  };
  const room = new EngineRoom(id, parts as unknown as Parts, {
    kept,
    background: (work) => void working.push(work),
    after: (ms, then) => {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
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
    signed: () => socket({ id: "s", nonce: "", signed: true, at: 0, protocol: CHAT_PROTOCOL }),
    settled: () => Promise.all(working),
  };
}
/** What an engine says to the greeting of its room. */
const signedIn = (own: EngineKey, hello: unknown, protocol = CHAT_PROTOCOL, signed = protocol) => {
  const text = chatSignInText(hello as { origin: string; nonce: string }, signed);
  const signature = sign(null, Buffer.from(text), own.privateKey).toString("base64url");
  return JSON.stringify({ t: "engine", protocol, key: own.key, signature });
};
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
    await room.message(made, signedIn(own, frames[0]));
    expect(frames.at(-1)).toMatchObject({ t: "ready" });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2 * SIGN_IN_MS);
    expect(closed).toEqual([]);
  });
});

describe("an engine of an older version", () => {
  const link: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];
  const OLD = CHAT_PROTOCOL - 1;
  /** Its room, how each try to sign in ended, and how often the store was written to. */
  const old = (entries: [string, unknown][], port: Partial<InstallationPort> = {}) => {
    const own = engineKey();
    const made = createRoom(entries, port, own.id);
    const { room, socket, values } = made;
    const written = [vi.spyOn(values, "set"), vi.spyOn(values, "delete")];
    const comes = async (protocol = OLD, signed = protocol) => {
      const one = socket();
      room.opened(one.made);
      await room.message(one.made, signedIn(own, one.frames[0], protocol, signed));
      return one;
    };
    const writes = () => written.reduce((all, { mock }) => all + mock.calls.length, 0);
    return { ...made, comes, id: own.id, writes };
  };
  const asks = (eventId: string, more: object = {}) =>
    ({
      t: "event",
      kind: "message",
      service: "slack",
      audience: "private",
      linkId: "link-1",
      eventId,
      threadId: "1",
      sentAt: Date.now(),
      ...("kind" in more ? {} : { text: "hello", files: [] }),
      ...more,
    }) as unknown as ChatDelivery;

  it("#5859: is told so, which costs one row however often it comes back, until it is let in", async () => {
    vi.useFakeTimers();
    const { comes, values, writes } = old([link]);
    for (const _ of ["first", "an hour later", "two hours later"]) {
      const { closed, frames } = await comes();
      expect(closed).toEqual([CLOSED.outdated]);
      expect(frames).toMatchObject([{ t: "hello" }]);
      expect(vi.getTimerCount()).toBe(0);
    }
    expect([...values.keys()]).toEqual(["link:link-1", "outdated"]);
    expect(writes()).toBe(1);
    expect((await comes(CHAT_PROTOCOL)).frames.at(-1)).toMatchObject({ t: "ready" });
    expect([...values.keys()]).toEqual(["link:link-1"]);
  });

  it("#5859: that nobody has linked is told so too, and nothing is kept of it", async () => {
    const { comes, values, writes } = old([]);
    expect((await comes()).closed).toEqual([CLOSED.outdated]);
    expect(writes()).toBe(0);
    expect(values.size).toBe(0);
  });

  it("#5859: whose signature doesn't hold for the version it says is refused, and nothing is kept", async () => {
    const { comes, writes } = old([link]);
    // One of the service's own version, said to be an older one's.
    expect((await comes(OLD, CHAT_PROTOCOL)).closed).toEqual([CLOSED.refused]);
    expect((await comes(CHAT_PROTOCOL, OLD)).closed).toEqual([CLOSED.refused]);
    // A newer one isn't told to update.
    expect((await comes(CHAT_PROTOCOL + 1)).closed).toEqual([CLOSED.refused]);
    expect(writes()).toBe(0);
  });

  it("#5859: ends the wait of a question at once, and none waits for it any more", async () => {
    vi.useFakeTimers();
    const told: [string, string][] = [];
    const { comes, room } = old([link], {
      held: async (_, run, now) => void told.push([run.eventId, now]),
      away: async () => {},
    });
    expect(await room.deliver(asks("e1"))).toBe("held");
    await comes();
    await vi.advanceTimersByTimeAsync(0);
    expect(told).toEqual([["e1", "outdated"]]);
    expect(await room.deliver(asks("e2"))).toBe("outdated");
    const press = { kind: "press", press: "post", card: "card-1" };
    expect(await room.deliver(asks("e3", press))).toBe("outdated");
    // Stop as when the computer is away.
    expect(await room.deliver(asks("e4", { kind: "stop" }))).toBe("away");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(told).toHaveLength(1);
  });

  it("#5859: takes the place of the connection it had, and ends what that one gave no word of", async () => {
    vi.useFakeTimers();
    const { comes, room, signed } = old([link]);
    const before = signed();
    const results: string[] = [];
    void room.deliver(asks("e1")).then((result) => results.push(result));
    await vi.advanceTimersByTimeAsync(0);
    expect(before.frames).toMatchObject([{ t: "event", eventId: "e1" }]);
    await comes();
    await vi.advanceTimersByTimeAsync(0);
    expect(before.closed).toEqual([CLOSED.replaced]);
    expect(results).toEqual(["outdated"]);
  });

  it("#5859: ends a press that waits for the computer at once", async () => {
    vi.useFakeTimers();
    const { comes, room } = old([link]);
    const results: string[] = [];
    const press = { kind: "press", press: "post", card: "card-1" };
    void room.deliver(asks("e1", press)).then((result) => results.push(result));
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual([]);
    await comes();
    await vi.advanceTimersByTimeAsync(0);
    expect(results).toEqual(["outdated"]);
    await vi.advanceTimersByTimeAsync(CHAT_PRESS_MS);
    expect(results).toHaveLength(1);
  });

  it("#5859: is forgotten with its last link", async () => {
    const { comes, room, values } = old([link], { end: async () => null });
    await comes();
    await room.ended({ linkId: "link-1", why: "app-removed" } as Parameters<
      EngineRoom["ended"]
    >[0]);
    expect(values.has("outdated")).toBe(false);
  });

  it("#5859: that comes while its first link is made leaves nothing when that link fails", async () => {
    const place = { placeId: "U0ANA", installationId: "slack:T0" };
    const until = Date.now() + MINUTE;
    const request = { service: "slack", until, stage: "finished", private: place };
    const { promise: linked, resolve: answers } = Promise.withResolvers<boolean>();
    const { comes, id, room, signed, values } = old([["request:secret", request]], {
      link: () => linked,
    });
    const { made } = signed();
    const linking = room.message(
      made,
      JSON.stringify({
        t: "call",
        id: "c1",
        kind: "link",
        linkId: "link-1",
        request: `${id}.secret`,
        placeId: "U0ANA",
        face: { name: "Otto", picture: null },
      }),
    );
    await vi.waitFor(() => expect(values.has("link:link-1")).toBe(true));
    await comes();
    expect(values.has("outdated")).toBe(true);
    answers(false);
    await linking;
    expect([...values.keys()].filter((key) => /^(link:|outdated)/.test(key))).toEqual([]);
  });
});

describe("a link that is over while another one is made", () => {
  const place = { placeId: "U0ANA", installationId: "slack:T0" };
  const begins = () => {
    const until = Date.now() + MINUTE;
    const request = { service: "slack", until, stage: "finished", private: place };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const old: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];
    const made = createRoom([old, ["request:secret", request]], { link: () => promise });
    const signed = made.signed();
    const frame = {
      ...{ t: "call", id: "c1", kind: "link", linkId: "link-2", request: "engine.secret" },
      ...{ placeId: "U0ANA", face: { name: "Otto", picture: null } },
    };
    const linking = made.room.message(signed.made, JSON.stringify(frame));
    return { ...made, ...signed, linking, resolve };
  };

  it("#6381: is told to its engine once that has its answer", async () => {
    const { closed, frames, linking, resolve, room, values } = begins();
    await vi.waitFor(() => expect(values.has("link:link-2")).toBe(true));
    await room.ended({ linkId: "link-1", why: "app-removed" });
    expect(closed).toEqual([]);
    resolve(true);
    await linking;
    expect(frames).toEqual([{ t: "answer", id: "c1", ok: true, value: null }]);
    expect(closed).toEqual([CLOSED.replaced]);
    expect(values.has("link:link-2")).toBe(true);
    expect(values.has("ended:link-1")).toBe(true);
  });

  it("#6381: is told to its engine once that knows what came of a sign-in", async () => {
    const { promise, resolve } = Promise.withResolvers<null>();
    const request = {
      ...{ service: "slack", until: Date.now() + MINUTE, stage: "returned" },
      ...{ code: digest("code"), sealed: "sealed" },
    };
    const { room, signed } = createRoom(
      [
        ["link:link-1", { installationId: "slack:T0" }],
        ["request:secret", request],
      ],
      {},
      "engine",
      { open: () => promise },
    );
    const { closed, frames, made } = signed();
    const finish = { t: "call", id: "c1", kind: "finish", request: "engine.secret", code: "code" };
    const finishing = room.message(made, JSON.stringify(finish));
    await room.ended({ linkId: "link-1", why: "app-removed" });
    expect(closed).toEqual([]);
    resolve(null);
    await finishing;
    expect(frames).toMatchObject([{ t: "answer", id: "c1" }]);
    expect(closed).toEqual([CLOSED.replaced]);
  });

  it("#6381: closes no connection that came meanwhile", async () => {
    const { linking, made, resolve, room, socket, values } = begins();
    await vi.waitFor(() => expect(values.has("link:link-2")).toBe(true));
    await room.ended({ linkId: "link-1", why: "app-removed" });
    made.close(CLOSED.replaced, "replaced");
    const next = socket({ id: "t", nonce: "", signed: true, at: 0, protocol: CHAT_PROTOCOL });
    resolve(true);
    await linking;
    expect(next.closed).toEqual([]);
  });
});

describe("a workspace's room", () => {
  it("#6381: hands a question over again only while its link is there", async () => {
    const at = Date.now() - MINUTE;
    const ana = { senderId: "U0ANA", placeId: "U0ANA", workspaceId: "T0", audience: "private" };
    const face = { name: "Otto", picture: null };
    const { kept, values } = store([
      ["sign-in", { sealed: "sealed", botUserId: "U0BOT", workspaceId: "T0", at }],
      ["link:U0ANA:U0ANA", { ...ana, linkId: "link-1", engineId: "engine", face, at }],
    ]);
    const { promise, reject } = Promise.withResolvers<never>();
    const deliver = vi.fn(() => promise);
    const ended = () => Promise.reject(new Error("The room can't be reached."));
    const parts = {
      now: Date.now,
      log: () => {},
      settings: { origin: "https://chat.example.com", slack: {} },
      seal: { open: async () => "token" },
      fetch: async () => Response.json({ ok: true }),
      engine: () => ({ deliver, ended }),
    };
    const working: Promise<unknown>[] = [];
    const room = createInstallationRoom("slack:T0", parts as unknown as Parts, {
      kept,
      background: (work) => void working.push(work.catch(() => {})),
      after: () => () => {},
    });
    const says = (id: string, event: object) =>
      room.slackEvent({ event_id: id, event_time: Math.floor(Date.now() / 1000), event }, false);
    const message = { type: "message", channel_type: "im", channel: "D0ANA", user: "U0ANA" };
    await says("Ev1", { ...message, text: "Is the light on?", ts: "1700000000.000200" });
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    await says("Ev2", { type: "app_uninstalled" });
    expect([...values.keys()].filter((key) => /^(link|sign-in)/.test(key))).toEqual([]);
    reject(new Error("The room can't be reached."));
    await Promise.all(working);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe("an open connection that another version of the service left", () => {
  const link: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];
  const run = { linkId: "link-1", eventId: "e0", threadId: "1", at: 0 };
  const stop: [string, unknown] = ["stop:link-1:1", { at: 0, linkId: "link-1", threadId: "1" }];
  /** One whose engine signed in with `protocol`, was told of a Stop and is at work. */
  const left = (protocol: number | undefined) => {
    const made = createRoom([link, stop], {});
    const state = { id: "s", nonce: "", signed: true, at: 0, stops: true as const, runs: [run] };
    return { ...made, ...made.socket({ ...state, ...(protocol !== undefined && { protocol }) }) };
  };
  const question = {
    ...{ t: "event", kind: "message", service: "slack", audience: "private", linkId: "link-1" },
    ...{ eventId: "e1", threadId: "2", text: "hello", files: [] },
  };
  const versions = [
    ["none", undefined, CLOSED.refused],
    ["an older one", CHAT_PROTOCOL - 1, CLOSED.outdated],
    ["a newer one", CHAT_PROTOCOL + 1, CLOSED.refused],
  ] as const;

  it.each(versions)(
    "#6381: is closed at its first word where it signed in with %s, and nothing it says counts",
    async (_, protocol, code) => {
      const { closed, frames, made, room, values } = left(protocol);
      await room.message(
        made,
        JSON.stringify({ t: "call", id: "c1", kind: "end", linkId: "link-1" }),
      );
      expect(closed).toEqual([code]);
      expect(frames).toEqual([]);
      expect(values.has("link:link-1")).toBe(true);
      expect(values.has(stop[0])).toBe(true);
      expect(values.get("away")).toMatchObject({ runs: [run] });
    },
  );

  it.each(versions)(
    "#6381: is given nothing where it signed in with %s",
    async (_, protocol, code) => {
      vi.useFakeTimers();
      const { closed, frames, room, values } = left(protocol);
      const given = { ...question, sentAt: Date.now() } as unknown as ChatDelivery;
      const result = await room.deliver(given);
      expect(result).toBe(code === CLOSED.outdated ? "outdated" : "held");
      expect(closed).toEqual([code]);
      expect(frames).toEqual([]);
      expect(values.get("away")).toMatchObject({ runs: [run] });
    },
  );

  it("#6381: goes on where it signed in with the version the service takes", async () => {
    vi.useFakeTimers();
    const { closed, frames, made, room, values } = left(CHAT_PROTOCOL);
    void room.deliver({ ...question, sentAt: Date.now() } as unknown as ChatDelivery);
    await vi.advanceTimersByTimeAsync(0);
    await room.message(made, JSON.stringify({ t: "here" }));
    expect(frames).toMatchObject([{ t: "event", eventId: "e1" }]);
    expect(closed).toEqual([]);
    expect(values.has(stop[0])).toBe(false);
  });
});

describe("an engine's day", () => {
  const got = JSON.stringify({ t: "got", linkId: "none", eventId: "e", result: "duplicate" });
  const link: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];

  it("#4187: an engine nobody linked anything to is soon closed and refused until the day is over", async () => {
    vi.useFakeTimers();
    const own = engineKey();
    const request = { service: "slack", until: Date.now() + MINUTE, stage: "new" };
    // Beginning to link costs nothing, so it changes nothing.
    const first = createRoom([["request:secret", request]], {}, own.id);
    const { made, closed } = first.signed();
    for (let i = 1; i < IDLE_FRAMES_A_DAY / 2; i += 1) await first.room.message(made, got);
    // The room rests, and the socket stays.
    const second = createRoom([...first.values], {}, own.id);
    for (let i = IDLE_FRAMES_A_DAY / 2; i < IDLE_FRAMES_A_DAY; i += 1)
      await second.room.message(made, got);
    expect(closed).toEqual([]);
    await second.room.message(made, got);
    expect(closed).toEqual([CLOSED.busy]);
    const comes = async (entries: [string, unknown][]) => {
      const { room, socket } = createRoom(entries, {}, own.id);
      const one = socket();
      room.opened(one.made);
      await room.message(one.made, signedIn(own, one.frames[0]));
      return one;
    };
    const kept = [...second.values];
    expect((await comes(kept)).closed).toEqual([CLOSED.busy]);
    // With a link it is somebody's.
    expect((await comes([...kept, link])).frames.at(-1)).toMatchObject({ t: "ready" });
    vi.advanceTimersByTime(DAY);
    expect((await comes(kept)).frames.at(-1)).toMatchObject({ t: "ready" });
  });

  it("#4187: an engine with a link, or whose person has just signed in, isn't taken for one of those", async () => {
    const request = { service: "slack", until: Date.now() + MINUTE, stage: "finished" };
    for (const one of [link, ["request:secret", request] as [string, unknown]]) {
      const { room, signed } = createRoom([one], {});
      const { made, closed } = signed();
      for (let i = 0; i < IDLE_FRAMES_A_DAY + 100; i += 1) await room.message(made, got);
      expect(closed).toEqual([]);
    }
  });

  it("#4187: no question is taken with the day's last calls, and what ends something goes on after them", async () => {
    const today = (calls: number): [string, unknown] => [
      "today",
      { since: Date.now(), calls, starts: 0, idle: 0 },
    ];
    const event = {
      t: "event",
      kind: "message",
      linkId: "link-1",
      eventId: "e1",
      text: "hello",
      files: [],
    } as unknown as ChatDelivery;
    const late = createRoom([link, today(CALLS_A_DAY - CALLS_KEPT)], {});
    late.signed();
    expect(await late.room.deliver(event)).toBe("spent");
    const early = createRoom([link, today(CALLS_A_DAY - CALLS_KEPT - 1)], {});
    const { made } = early.signed();
    const taken = early.room.deliver(event);
    const running = { t: "got", linkId: "link-1", eventId: "e1", result: "running" };
    await early.room.message(made, JSON.stringify(running));
    expect(await taken).toBe("running");

    const over = createRoom([link, today(CALLS_A_DAY)], {
      send: async () => ({ outcome: "posted" }),
    });
    const { made: socket, frames } = over.signed();
    const send = async (what: object) => {
      const sendId = `send-${frames.length}`;
      const call = { t: "call", id: "c1", kind: "send", sendId, linkId: "link-1", threadId: "1" };
      await over.room.message(socket, JSON.stringify({ ...call, at: Date.now(), what }));
      return (frames.at(-1) as unknown as { value: { outcome: string } }).value.outcome;
    };
    expect(await send({ as: "post", text: "late" })).toBe("failed");
    expect(await send({ as: "status", status: "waiting" })).toBe("failed");
    expect(await send({ as: "status", status: "done" })).toBe("posted");
    expect(await send({ as: "card-gone", card: "card-1" })).toBe("posted");
  });

  it("#4187: an engine that never stops talking is closed for the day, however slowly it does", async () => {
    vi.useFakeTimers();
    const { room, values, signed } = createRoom([link], {});
    const first = signed();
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
    expect([...values.keys()]).toEqual(["link:link-1"]);
    vi.advanceTimersByTime(DAY);
    const third = signed();
    await room.message(third.made, got);
    expect(third.closed).toEqual([]);
  });
});

describe("a question its person read won't run", () => {
  const link: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];
  const question = {
    t: "event",
    kind: "message",
    linkId: "link-1",
    eventId: "e1",
    threadId: "1",
    text: "hello",
    files: [],
  };
  it("#5896: a question deleted before arrival sends no frame and registers no file", async () => {
    const { room, signed, values } = createRoom([link], {});
    const { frames } = signed();
    const sentAt = Date.now() + 0.25;
    const files = [{ id: "F1", name: "plan.txt", type: "text/plain", size: 12 }];
    await room.takeBack("link-1", { sentAt });
    const delivery = { ...question, service: "slack", sentAt, files } as ChatDelivery;
    const result = room.deliver(delivery);
    expect(frames).toEqual([]);
    expect(values.has("file:link-1:e1")).toBe(false);
    expect(await result).toBe("taken-back");
  });

  /** Has the engine send something about it, and gives what the service says of that. */
  const sender =
    (room: EngineRoom, made: RoomSocket, frames: unknown[]) =>
    async (what: object, more: object = {}) => {
      const sendId = `send-${frames.length}`;
      const call = { t: "call", id: "c1", kind: "send", sendId, linkId: "link-1", threadId: "1" };
      const given = { ...call, eventId: "e1", at: Date.now(), what, ...more };
      await room.message(made, JSON.stringify(given));
      return (frames.at(-1) as { value: object }).value;
    };
  /** The engine says nothing to this one in time. */
  const givenUp = async (delivery: object, id?: string) => {
    vi.useFakeTimers();
    const { room, signed, values } = createRoom([link], {}, id);
    signed();
    const result = room.deliver(delivery as ChatDelivery);
    await vi.advanceTimersByTimeAsync(CHAT_GOT_MS);
    // A question waits for its computer first.
    expect(await result).toBe("text" in delivery ? "held" : "silent");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await room.wake();
    return [...values];
  };

  it("#5338: is kept, so a room that rested refuses all that would show there and uses up no id", async () => {
    const sent: ChatSend["what"][] = [];
    const { room, signed, values } = createRoom(await givenUp(question), {
      send: async (_, { what }) => (sent.push(what), { outcome: "posted" }),
    });
    const { made, frames } = signed();
    const send = sender(room, made, frames);
    const kept = [...values];
    for (const what of [
      { as: "post", text: "the answer" },
      { as: "files", files: ["F1"] },
      { as: "card", card: "card-1", text: "the answer" },
      { as: "offer", card: "card-2", text: "a new chat" },
      // Where no card can show the answer.
      { as: "status", status: "waiting", why: "too-long" },
    ])
      expect(await send(what)).toEqual({ outcome: "failed", why: "too-late" });
    expect([...values]).toEqual(kept);
    expect(sent).toEqual([]);

    // What takes a sign away goes through, and says nothing else.
    const gone = { as: "card-gone", card: "card-1" };
    const done = { as: "status", status: "done" };
    for (const what of [{ as: "status", status: "failed", why: "kept" }, done])
      expect(await send(what)).toEqual({ outcome: "posted" });
    // A card that goes names its card, and no question.
    expect(await send(gone, { eventId: undefined })).toEqual({ outcome: "posted" });
    expect(sent).toEqual([done, done, gone]);
    // At an address of its own the line that it won't run is all there is, and stays.
    expect(await send(done, { reply: "token" })).toEqual({ outcome: "posted" });
    expect(await send({ ...done, alone: "e1" })).toEqual({ outcome: "posted" });
    expect(sent).toHaveLength(3);

    // Any other question of that thread is answered.
    expect(await send({ as: "post", text: "another" }, { eventId: "e2" })).toEqual({
      outcome: "posted",
    });
  });

  it("#5338: takes no sign of another question there away as it ends, whether that runs or has just come", async () => {
    const sent: ChatSend["what"][] = [];
    const { room, signed } = createRoom(await givenUp(question), {
      send: async (_, { what }) => (sent.push(what), { outcome: "posted" }),
    });
    const { made, frames } = signed();
    const send = sender(room, made, frames);
    const done = { as: "status", status: "done" };
    const next = room.deliver({ ...question, eventId: "e2" } as unknown as ChatDelivery);
    expect(await send(done)).toEqual({ outcome: "posted" });
    const got = { t: "got", linkId: "link-1", eventId: "e2", result: "running" };
    await room.message(made, JSON.stringify(got));
    expect(await next).toBe("running");
    expect(await send(done)).toEqual({ outcome: "posted" });
    expect(sent).toEqual([]);
    // The second one's own end, and then there is none it could take away.
    await send(done, { eventId: "e2" });
    await send(done);
    expect(sent).toEqual([done, done]);
  });

  it("#5338: isn't given up once a send names it, though its engine's word was lost", async () => {
    vi.useFakeTimers();
    const { room, signed, values } = createRoom([link], {
      send: async () => ({ outcome: "posted" }),
    });
    const { made, frames } = signed();
    const result = room.deliver(question as unknown as ChatDelivery);
    const send = sender(room, made, frames);
    expect(await send({ as: "post", text: "the answer" })).toEqual({ outcome: "posted" });
    expect(await result).toBe("running");
    await vi.advanceTimersByTimeAsync(CHAT_GOT_MS);
    expect(about(values, "e1")).toEqual([]);
    expect(made.state!.runs).toMatchObject([{ eventId: "e1" }]);
  });

  it("#5338: is told what became of a post from before, asked for again after it", async () => {
    const outcome = { outcome: "posted" };
    const before: [string, unknown] = ["send:send-1", { at: Date.now(), outcome }];
    const { room, signed } = createRoom([before, ...(await givenUp(question))], {});
    const { made, frames } = signed();
    const send = sender(room, made, frames);
    const post = { as: "post", text: "the answer" };
    expect(await send(post, { sendId: "send-1" })).toEqual(outcome);
    expect(await send(post, { sendId: "send-2" })).toMatchObject({ outcome: "failed" });
  });

  /** A file for Discord, whose request is its post. */
  const file = (room: EngineRoom, sendId: string, eventId: string) =>
    room.beginFileSend("link-1", { sendId, at: Date.now(), threadId: "1", eventId });

  it("#5375: refuses a file for Discord that names it and uses up no id, and keeps what became of one from before", async () => {
    const outcome = { outcome: "posted" };
    const before: [string, unknown] = ["send:send-1", { at: Date.now(), outcome }];
    const { room, values } = createRoom([before, ...(await givenUp(question))], {});
    const kept = [...values];
    expect(await file(room, "send-1", "e1")).toEqual(outcome);
    expect(await file(room, "send-2", "e1")).toEqual({ outcome: "failed", why: "too-late" });
    expect([...values]).toEqual(kept);
    // One that names another question of that thread goes.
    expect(await file(room, "send-3", "e2")).toBeNull();
  });

  it("#5375: isn't given up once a file for Discord names it, though its engine's word was lost", async () => {
    vi.useFakeTimers();
    const { room, signed, values } = createRoom([link], {});
    signed();
    const result = room.deliver(question as unknown as ChatDelivery);
    expect(await file(room, "send-1", "e1")).toBeNull();
    expect(await result).toBe("running");
    await vi.advanceTimersByTimeAsync(CHAT_GOT_MS);
    expect(about(values, "e1")).toEqual([]);
  });

  it("#5338: is told at once to an engine that is there, and the newest ones at a sign-in", async () => {
    vi.useFakeTimers();
    const own = engineKey();
    const { room, signed } = createRoom([link], {});
    const { frames } = signed();
    void room.deliver(question as unknown as ChatDelivery);
    await vi.advanceTimersByTimeAsync(CHAT_GOT_MS + HOLD_MS);
    await room.wake();
    const late = { linkId: "link-1", eventId: "e1" };
    expect(frames).toMatchObject([{ t: "event" }, { t: "late", ...late }]);

    // Each as long as an id can be.
    const many = Array.from({ length: MAX_LATE + 1 }, (_, at): [string, unknown] => {
      const [linkId, eventId] = ["l".repeat(64), `${at}`.padStart(128, "e")];
      return [`late:${linkId} ${eventId}`, { at, linkId, eventId }];
    });
    const next = createRoom([link, ...many], {}, own.id);
    const { made, frames: told } = next.socket();
    next.room.opened(made);
    await next.room.message(made, signedIn(own, told[0]));
    const ready = told[1] as unknown as { late: { eventId: string }[] };
    expect(ready.late).toHaveLength(MAX_LATE);
    expect(ready.late[0]!.eventId).toBe(`${MAX_LATE}`.padStart(128, "e"));
    expect(JSON.stringify(ready).length).toBeLessThan(CHAT_FRAME_MAX_BYTES / 2);
  });

  it("#5338: is told to its engine after each sign-in, for a day", async () => {
    const own = engineKey();
    let entries = await givenUp(question, own.id);
    const told = async () => {
      const { room, socket, values } = createRoom(entries, {}, own.id);
      const { made, frames } = socket();
      room.opened(made);
      await room.message(made, signedIn(own, frames[0]));
      entries = [...values];
      return frames.slice(1);
    };
    const late = { linkId: "link-1", eventId: "e1" };
    // In what an engine reads before it sends anything, and once more for an older one.
    for (const _ of ["first", "second"])
      expect(await told()).toMatchObject([
        { t: "ready", late: [late] },
        { t: "late", ...late },
      ]);
    vi.advanceTimersByTime(KEEP_MS);
    const { room, values } = createRoom(entries, {}, own.id);
    await room.wake();
    entries = [...values];
    expect(about(values, "e1")).toEqual([]);
    const [ready, ...more] = await told();
    expect(ready).not.toHaveProperty("late");
    expect(more).toEqual([]);
  });

  it.each([
    ["a stop", { kind: "stop" }],
    ['a press on "See it"', { kind: "press", card: "card-1", press: "see" }],
  ])("#5338: is kept only where it begins something, and not for %s", async (_, what) => {
    const { files: _files, text: _text, ...event } = question;
    const kept = await givenUp({ ...event, ...what });
    expect(kept.filter(([name]) => name.startsWith("late:"))).toEqual([]);
  });
});

describe.each(["post", "dont"] as const)("a press on a card (%s)", (which) => {
  const link: [string, unknown] = ["link:link-1", { installationId: "slack:T0" }];
  const pressed = (eventId = "p1", card = "card-1", press: string = which) =>
    ({
      ...{ t: "event", kind: "press", linkId: "link-1", eventId, threadId: "1" },
      ...{ card, press },
    }) as unknown as ChatDelivery;
  const got = (eventId = "p1", linkId = "link-1") =>
    JSON.stringify({ t: "got", linkId, eventId, result: "running" });
  const posting: Partial<InstallationPort> = { send: async () => ({ outcome: "posted" }) };
  let sends = 0;
  const send = async (
    room: EngineRoom,
    to: ReturnType<ReturnType<typeof createRoom>["signed"]>,
    what: object,
  ) => {
    const call = { t: "call", id: "c1", kind: "send", sendId: `s${(sends += 1)}` };
    const given = { ...call, linkId: "link-1", threadId: "1", eventId: "p1", at: Date.now(), what };
    await room.message(to.made, JSON.stringify(given));
    return (to.frames.at(-1) as unknown as { value: object }).value;
  };
  const ANSWER = { as: "post", text: "the answer" };
  const TOO_LATE = { outcome: "failed", why: "too-late" };
  const late = { linkId: "link-1", eventId: "p1" };

  it("#5427: is waited for as long as it says itself, and then nothing of it is taken, by a room that rested too", async () => {
    vi.useFakeTimers();
    const { room, signed, values } = createRoom([link], posting);
    const engine = signed();
    const settled = vi.fn<(result: string) => void>();
    const result = room.deliver(pressed()).then(settled);
    expect(engine.frames).toMatchObject([{ t: "event", until: Date.now() + CHAT_PRESS_MS }]);
    await vi.advanceTimersByTimeAsync(CHAT_PRESS_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(settled).toHaveBeenCalledWith("silent");
    expect(engine.frames.slice(1)).toMatchObject([{ t: "late", ...late }]);
    const rested = createRoom([...values], posting);
    for (const [one, to] of [
      [room, engine],
      [rested.room, rested.signed()],
    ] as const) {
      await one.message(to.made, got());
      for (const what of [
        { as: "card-gone", card: "card-1", posted: true },
        ANSWER,
        { as: "files", files: ["F1"] },
      ])
        expect(await send(one, to, what)).toEqual(TOO_LATE);
      const file = { sendId: "f1", at: Date.now(), threadId: "1", eventId: "p1" };
      expect(await one.beginFileSend("link-1", file)).toEqual(TOO_LATE);
    }
  });

  it("#5427: that a room stopped waiting for is given up, and one it waits for isn't said to be", async () => {
    vi.useFakeTimers();
    const own = engineKey();
    const signIn = async ({ room, socket }: ReturnType<typeof createRoom>) => {
      const { made, frames } = socket();
      room.opened(made);
      await room.message(made, signedIn(own, frames[0]));
      return { made, frames, closed: [] };
    };
    const first = createRoom([link], posting, own.id);
    void first.room.deliver(pressed());
    // Its engine wasn't there, and is handed it as it connects.
    const ready = await signIn(first);
    expect(ready.frames.slice(1)).toMatchObject([
      { t: "ready", at: Date.now() },
      { t: "event", eventId: "p1" },
    ]);
    expect(ready.frames[1]).not.toHaveProperty("late");
    expect((await signIn(createRoom([...first.values], posting, own.id))).frames).toMatchObject([
      { t: "hello" },
      { t: "ready", late: [late] },
      { t: "late", ...late },
    ]);
    // Taken in time, it is given up no more, however late the word of it comes a second time.
    expect(await send(first.room, ready, ANSWER)).toEqual({ outcome: "posted" });
    const { length } = ready.frames;
    await first.room.message(ready.made, got());
    expect(ready.frames).toHaveLength(length);
    expect(about(first.values, "p1")).toEqual([]);
  });

  it("#5427: is the only one its engine is handed for that card until something came of it", async () => {
    const { room, signed } = createRoom([link], posting);
    const { made, frames } = signed();
    const events = () => frames.map((frame) => (frame as { eventId?: string }).eventId);
    const first = room.deliver(pressed());
    expect(await room.deliver(pressed("p2"))).toBe("running");
    const other = room.deliver(pressed("p3", "card-2"));
    expect(events()).toEqual(["p1", "p3"]);
    await room.message(made, got());
    await room.message(made, got("p3"));
    expect([await first, await other]).toEqual(["running", "running"]);
    void room.deliver(pressed("p4")).catch(() => {});
    expect(events()).toEqual(["p1", "p3", "p4"]);
    await room.message(made, got("p4"));
  });

  it("#5427: is given up only where it posts, by a no to the same card or a Stop in the same thread", async () => {
    // A thread can have a link of its own beside its channel's.
    const { room, signed, values } = createRoom([link, ["link:link-2", link[1]]], posting);
    const { made, frames } = signed();
    const said = () =>
      frames.map((frame) => {
        const { t, eventId } = frame as { t: string; eventId: string };
        return `${t} ${eventId}`;
      });
    const stop = (eventId: string, threadId: string, linkId = "link-1") =>
      ({ t: "event", kind: "stop", linkId, eventId, threadId }) as unknown as ChatDelivery;
    const first = room.deliver(pressed());
    void room.deliver(pressed("p2", "card-2", "dont"));
    void room.deliver(stop("s1", "2"));
    void room.deliver(stop("s3", "1", "link-2"));
    expect(said()).toEqual(["event p1", "event p2", "event s1", "event s3"]);
    void room.deliver(stop("s2", "1"));
    void room.deliver(pressed("p3", "card-1", "dont"));
    if (which === "dont") {
      expect(said().slice(4)).toEqual(["event s2"]);
      await room.message(made, got());
      expect(about(values, "p1")).toEqual([]);
    } else {
      expect(said().slice(4)).toEqual(["late p1", "event s2", "event p3"]);
      // Its word comes after that, and nothing of it is taken.
      await room.message(made, got());
      expect(said().at(-1)).toBe("late p1");
      expect(about(values, "p1")).toHaveLength(1);
    }
    expect(await first).toBe("running");
    for (const id of ["p2", "p3", "s1", "s2"]) await room.message(made, got(id));
    await room.message(made, got("s3", "link-2"));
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
