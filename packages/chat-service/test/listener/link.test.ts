import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { CHAT_PROTOCOL, chatFilePath } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import type { RoomSocket } from "../../src/handler.ts";
import { ServiceLink } from "../../src/listener/link.ts";
import { HEARD_A_DAY, type Resume } from "../../src/listener/listener.ts";
import { ListenerRoom } from "../../src/listener/listener-room.ts";
import { readSettings, sessionFile } from "../../src/listener/main.ts";
import { createPosts } from "../../src/listener/posts.ts";
import {
  callOf,
  HEARD_A_MINUTE,
  heardOf,
  listenerSignInText,
  PING,
  readPiece,
  type ToListener,
  type Heard,
} from "../../src/listener/protocol.ts";
import * as room from "../../src/room.ts";
import { MINUTE } from "../../src/room.ts";
import { LINES } from "../../src/words.ts";
import { engineKey } from "../stand-ins.ts";
import { LOGIN } from "./gateway-stand-in.ts";
import { BEA, CHANNEL, createServer, DIRECT, EVE, idAt, soon, type Server } from "./server.ts";

let server: Server;
beforeEach(async () => {
  server = await createServer();
});
afterEach(() => server.close());

const say = (text: string) => server.gateway.happen("MESSAGE_CREATE", server.direct(text));

describe("The listener and the service", () => {
  it("#4187: only the listener's own key gets in, and one that has it takes the other's place", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const stranger = server.listen({ key: privateKey });
    await soon(() => expect(server.world.lines.join()).toContain("connection ended (4401)"));
    expect(stranger.health()).toContain("service=0");
    stranger.stop();
    const first = server.listen();
    await server.ready(first);
    const second = server.listen();
    await soon(() => expect(second.health()).toContain("service=1"));
    await soon(() => expect(server.world.lines.join()).toContain("connection ended (4409)"));
  });

  it.each(["hears Discord", "rests until Discord allows a new session"])(
    "#6435: one whose place another took while it %s is over, and connects to nothing again",
    async (how) => {
      const rests = how !== "hears Discord";
      if (rests) server.gateway.control.limit.remaining = 0;
      const first = server.listen(rests ? { pause: () => new Promise(() => {}) } : {});
      await soon(() => expect(first.health()).toContain(`discord=${Number(!rests)} service=1`));
      const began = server.gateway.said.length;
      server.gateway.control.limit.remaining = 1_000;
      const second = server.listen();
      expect(await first.done).toBe("replaced");
      await server.ready(second);
      const opened = server.opened.length;
      // Longer than the pauses of these tests.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(server.opened).toHaveLength(opened);
      expect(first.health()).toContain("discord=0 service=0");
      expect(second.health()).toContain("discord=1 service=1");
      expect(server.gateway.said.slice(began).filter(({ op }) => op === 2)).toHaveLength(1);
    },
  );

  it("#4187: what is said while the service is away comes when it is back, once", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    say("before");
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    await server.world.host.close();
    say("while it was away");
    await soon(() => expect(listener.health()).toContain("service=0"));
    await soon(() => expect(listener.health()).toContain("waiting=1"));
    await server.world.restart();
    await soon(() => expect(listener.health()).toMatch(/service=1 .*waiting=0/));
    // The engine isn't back in time, so its person is told. Nothing goes to the engine again.
    await soon(() => expect(server.world.waiting()).toHaveLength(1));
    server.world.pass(2 * MINUTE);
    await server.world.host.tick();
    await soon(() => expect(server.gateway.texts(DIRECT)).toContain(LINES.unreachable("Otto")));
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#5721: a message deleted before the service took it is never handed over", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    await server.world.host.close();
    await soon(() => expect(listener.health()).toContain("service=0"));
    const message = server.direct("never mind");
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(listener.health()).toContain("waiting=1"));
    server.gateway.happen("MESSAGE_DELETE", { id: message.id, channel_id: DIRECT });
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    await server.world.restart();
    await soon(() => expect(listener.health()).toMatch(/service=1 .*waiting=0/));
    await server.world.host.settled();
    expect(server.world.waiting()).toEqual([]);
    expect(server.gateway.texts(DIRECT)).toEqual([]);
  });

  it("#5721: a deletion is taken at once, however slow Discord is to take the line away", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    engine.socket.terminate();
    await engine.closed;
    const message = server.direct("never mind");
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(server.world.waiting()).toHaveLength(1));
    await soon(() => expect(server.gateway.texts(DIRECT)).toHaveLength(1));
    await server.world.host.settled();
    const { promise, resolve } = Promise.withResolvers<void>();
    // Until that ends Discord gives no answer.
    server.gateway.next.push(promise);
    server.gateway.happen("MESSAGE_DELETE", { id: message.id, channel_id: DIRECT });
    await soon(() => expect(server.world.waiting()).toEqual([]));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    resolve();
    await server.world.host.settled();
    expect(server.gateway.texts(DIRECT)).toEqual([]);
  });

  it("#5721: a deletion that didn't get through goes again, and what it names doesn't run", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    engine.socket.terminate();
    await engine.closed;
    const message = server.direct("never mind");
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(server.world.waiting()).toHaveLength(1));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    await server.world.host.settled();
    server.world.host.lost.add("takeBack");
    server.gateway.happen("MESSAGE_DELETE", { id: message.id, channel_id: DIRECT });
    await soon(() => expect(server.world.lines).toContain("A message wasn't taken."));
    expect(listener.health()).toContain("waiting=1");
    expect(server.world.waiting()).toHaveLength(1);
    server.world.host.lost.delete("takeBack");
    server.opened.at(-1)!.close();
    await soon(() => expect(server.world.waiting()).toEqual([]));
    await soon(() => expect(listener.health()).toMatch(/service=1 .*waiting=0/));
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([]));
  });

  it("#5721: the service hears of a deletion by ids alone, and only of a message the app was sent", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    const heard = vi.spyOn(ListenerRoom.prototype, "message");
    const frames = () =>
      heard.mock.calls
        .map(([, text]) => JSON.parse(String(text)) as { t: string; message?: object })
        .filter(({ t }) => t === "deleted");
    const message = server.direct("never mind");
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    server.gateway.happen("MESSAGE_DELETE", { id: "990000000000000009", channel_id: DIRECT });
    server.gateway.happen("MESSAGE_DELETE", { id: message.id, channel_id: DIRECT });
    await soon(() => expect(frames()).toHaveLength(1));
    const ids = { id: message.id, user: BEA, channel: DIRECT, server: null };
    expect(frames()).toEqual([{ t: "deleted", message: ids }]);
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    heard.mockRestore();
  });

  it("#4187: a new start goes on where the service had taken everything", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const first = server.listen();
    await server.ready(first);
    say("one");
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    await server.world.host.close();
    await soon(() => expect(first.health()).toContain("service=0"));
    say("two");
    say("three");
    await soon(() => expect(first.health()).toContain("waiting=2"));
    const session = first.session();
    first.stop();
    await first.done;
    await server.world.restart();
    const second = server.listen({ session });
    await soon(() => expect(second.health()).toMatch(/service=1 heard=2 .*waiting=0/));
    expect(server.gateway.said.filter(({ op }) => op === 2)).toHaveLength(1);
  });

  it("#4187: a flood leaves the newest messages waiting and no more than a few of them", async () => {
    const listener = server.listen();
    await server.ready(listener);
    await server.world.host.close();
    await soon(() => expect(listener.health()).toContain("service=0"));
    for (let one = 0; one < 260; one += 1)
      server.gateway.happen(
        "MESSAGE_CREATE",
        server.direct("again", { author: { id: `80000000000000${1_000 + one}` } }),
      );
    await soon(() => expect(listener.health()).toMatch(/waiting=200 dropped=60/));
    // One person can't fill it.
    for (let one = 0; one < 60; one += 1) say("mine");
    await soon(() => expect(listener.health()).toMatch(/heard=300/));
    await server.world.restart();
  });

  it("#6281: something else that connects to the stand-in for Discord takes no message from the listener", async () => {
    const listener = server.listen();
    await server.ready(listener);
    // Another test's program can still be trying the port its own server had.
    const stranger = new WebSocket(`ws://127.0.0.1:${server.gateway.port}/`);
    await new Promise((resolve) => stranger.addEventListener("open", resolve));
    say("hello");
    await soon(() => expect(listener.health()).toContain("heard=1 "));
    stranger.close();
  });

  it("#4187: one person is heard so many times a day, and then reads once an hour that nothing runs", async () => {
    const listener = server.listen();
    await server.ready(listener);
    // Only what the listener itself does counts here.
    await server.world.host.close();
    await soon(() => expect(listener.health()).toContain("service=0"));
    for (let heard = 20; heard <= HEARD_A_DAY; heard += 20) {
      for (let one = 0; one < 20; one += 1) say("again");
      await soon(() => expect(listener.health()).toContain(`heard=${heard} `));
      server.world.pass(61_000);
    }
    say("one more");
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([LINES.today()]));
    server.world.pass(61_000);
    say("and one more");
    server.gateway.happen(
      "MESSAGE_CREATE",
      server.direct("someone else", { author: { id: EVE }, channel_id: "610000000000000002" }),
    );
    await soon(() => expect(listener.health()).toContain(`heard=${HEARD_A_DAY + 1} `));
    expect(server.gateway.texts(DIRECT)).toHaveLength(1);
    server.world.pass(24 * 60 * 60_000);
    say("the next day");
    await soon(() => expect(listener.health()).toContain(`heard=${HEARD_A_DAY + 2} `));
    await server.world.restart();
  });

  it("#4187: however much everybody says at once, it goes to the service no faster than that takes it", async () => {
    vi.useFakeTimers();
    try {
      const sent: number[] = [];
      class Socket extends EventTarget {
        readyState = WebSocket.OPEN;
        say(frame: object) {
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
        }
        send(data: string) {
          if (data === PING) return;
          sent.push(Date.now());
          const { message } = JSON.parse(data) as { message: Heard };
          this.say({ t: "taken", id: message.id });
        }
        close() {}
      }
      const socket = new Socket();
      const link = new ServiceLink({
        origin: "https://chat.example.com",
        sign: () => "",
        open: () => socket as unknown as WebSocket,
        pause: async () => {},
        random: () => 0,
        now: Date.now,
        log: () => {},
        call: async () => ({ ok: null }),
        done: () => {},
        late: () => {},
      });
      void link.run();
      socket.say({ t: "ready" });
      let id = 0;
      for (let burst = 0; burst < 13; burst += 1) {
        for (let one = 0; one < 190; one += 1) {
          const ids = { id: String((id += 1)), user: BEA, channel: DIRECT, server: null };
          link.hear({ ...ids, text: "", files: [] }, Date.now());
        }
        await vi.advanceTimersByTimeAsync(8_000);
      }
      const most = Math.max(
        ...sent.map((from) => sent.filter((at) => at >= from && at <= from + 60_000).length),
      );
      expect(most).toBeGreaterThan(HEARD_A_MINUTE / 2);
      expect(most).toBeLessThan(HEARD_A_MINUTE);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a message the service doesn't take", () => {
    const START = Date.UTC(2026, 0, 5);
    const ids = { id: "7", user: BEA, channel: DIRECT, server: null };
    const words = { ...ids, text: "canary-question", files: [] };
    /** A link to a service that takes nothing, on a clock only the test moves. */
    const link = () => {
      const sent: string[] = [];
      const said: string[] = [];
      let skipped = 0;
      class Socket extends EventTarget {
        readyState = WebSocket.OPEN;
        send(data: string) {
          if (data !== PING) sent.push((JSON.parse(data) as { t: string }).t);
        }
        close() {
          this.dispatchEvent(new Event("close"));
        }
      }
      let socket: Socket;
      const made = new ServiceLink({
        origin: "https://chat.example.com",
        sign: () => "",
        open: () => (socket = new Socket()) as unknown as WebSocket,
        pause: async () => {},
        random: () => 0,
        now: () => Date.now() + skipped,
        log: () => {},
        call: async () => ({ ok: null }),
        done: (id) => void said.push(`done ${id}`),
        late: (id) => void said.push(`late ${id}`),
      });
      void made.run();
      return {
        link: made,
        said,
        sent,
        /** The machine slept: no timer saw that time. */
        sleeps: (ms: number) => void (skipped += ms),
        ready: () => socket.dispatchEvent(new MessageEvent("message", { data: '{"t":"ready"}' })),
      };
    };
    beforeEach(() => void vi.useFakeTimers({ now: START }));
    afterEach(() => void vi.useRealTimers());

    it("#6435: waits two minutes from when it was written, and then its words are gone", async () => {
      const at = link();
      at.link.hear(words, START - 30_000);
      at.link.hear({ ...words, id: "8" }, START);
      await vi.advanceTimersByTimeAsync(89_999);
      expect([at.link.waiting, at.said]).toEqual([2, []]);
      await vi.advanceTimersByTimeAsync(1);
      expect([at.link.waiting, at.said]).toEqual([1, ["done 7", "late 7"]]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect([at.link.waiting, at.link.dropped]).toEqual([0, 2]);
      at.ready();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(at.sent).toEqual([]);
    });

    it("#6435: never leaves after that, however late the machine's timers are", async () => {
      const at = link();
      at.link.hear(words, START);
      at.sleeps(2 * MINUTE);
      at.ready();
      expect(at.sent).toEqual([]);
      expect(at.said).toEqual(["done 7", "late 7"]);
    });

    it("#6435: that may have arrived all the same ends with no word to its person", async () => {
      const [now, before] = [link(), link()];
      now.ready();
      now.link.hear(words, START);
      expect(now.sent).toEqual(["heard"]);
      // From before this program started. It never left this one.
      before.link.hear(words, START, { left: true });
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      expect([now.said, before.said]).toEqual([["done 7"], ["done 7"]]);
      expect(before.sent).toEqual([]);
    });

    it("#6435: goes no more once its person deleted it, and the service hears of that for three minutes", async () => {
      const at = link();
      at.ready();
      at.link.hear(words, START);
      expect(at.link.takeBack(ids, START)).toBe(true);
      expect([at.link.waiting, at.sent]).toEqual([1, ["heard"]]);
      // No word of either comes, so the connection is made anew.
      await vi.advanceTimersByTimeAsync(11_000);
      at.ready();
      expect(at.sent).toEqual(["heard", "deleted", "deleted"]);
      // One that never left, and one from before this program started.
      at.link.hear({ ...words, id: "8" }, Date.now());
      expect(at.link.takeBack({ ...ids, id: "8" }, Date.now())).toBe(false);
      at.link.hear({ ...words, id: "9" }, Date.now(), { left: true });
      expect(at.link.takeBack({ ...ids, id: "9" }, Date.now() - 2 * MINUTE)).toBe(true);
      expect(at.link.waiting).toBe(2);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(at.link.waiting).toBe(1);
      await vi.advanceTimersByTimeAsync(START + 3 * MINUTE - Date.now() - 1);
      expect(at.link.waiting).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(at.link.waiting).toBe(0);
      expect(at.said.filter((one) => one.startsWith("late"))).toEqual([]);
    });

    it("#6435: leaves no timer behind when the listener stops", async () => {
      const at = link();
      at.link.hear(words, START);
      at.link.stop();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("while the service is away", () => {
    /** The listener, a linked person and a service that is gone. */
    const away = async () => {
      const engine = await server.engine();
      await server.link(engine, "direct");
      const listener = server.listen();
      await server.ready(listener);
      await server.world.host.close();
      await soon(() => expect(listener.health()).toContain("service=0"));
      server.world.still();
      const says = (text: string, ms = 0) => {
        const message = server.direct(text, { id: idAt(server.world.now() - ms) });
        server.gateway.happen("MESSAGE_CREATE", message);
        return message;
      };
      return { engine, listener, says };
    };

    it("#6435: a question whose two minutes end is told so once and never runs", async () => {
      const { engine, listener, says } = await away();
      says("is it on?", 2 * MINUTE - 200);
      await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([LINES.serverCouldnt()]));
      // One that comes too late from Discord as well, with no second line in the same hour.
      says("is it on now?", 2 * MINUTE);
      await soon(() => expect(listener.health()).toMatch(/heard=2 .*waiting=0 dropped=2/));
      const { seq, seen } = listener.session()!;
      expect(seq).toBe(seen);
      await server.world.restart();
      await server.ready(listener);
      await server.world.host.settled();
      expect(engine.deliveries).toEqual([]);
      expect(server.gateway.texts(DIRECT)).toEqual([LINES.serverCouldnt()]);
    });

    it("#6435: one from Discord that is too late already is told so, unless a listener had it before", async () => {
      const { listener, says } = await away();
      says("one");
      await soon(() => expect(listener.health()).toContain("waiting=1"));
      const session = listener.session()!;
      listener.stop();
      await listener.done;
      const two = says("two");
      server.world.pass(2 * MINUTE);
      const second = server.listen({ session });
      await soon(() => expect(second.health()).toContain("dropped=2"));
      // The first may have been answered. Discord posts a line once for each message.
      const content = LINES.serverCouldnt();
      const lines = () => server.gateway.asked.filter(({ body }) => body.nonce !== undefined);
      await soon(() => expect(lines()).toMatchObject([{ body: { content, nonce: two.id } }]));
      await server.world.restart();
    });
  });

  describe("over a restart of the listener", () => {
    const FILE = {
      id: "990000000000000001",
      filename: "canary.txt",
      content_type: "text/plain",
      size: 5,
      url: "https://cdn.discordapp.com/attachments/1/2/canary.txt?ex=1",
    };
    let folder: string;
    beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "listener-"))));
    afterEach(() => rmSync(folder, { recursive: true, force: true }));
    /** A question that waits at the service for its computer, taken by the first listener. */
    const waits = async (given: { behind?: number } = {}) => {
      const engine = await server.engine();
      await server.link(engine, "direct");
      const listener = server.listen(given);
      await server.ready(listener);
      engine.socket.terminate();
      await engine.closed;
      const message = server.direct("canary-question", { attachments: [FILE] });
      server.gateway.happen("MESSAGE_CREATE", message);
      await soon(() => expect(server.world.waiting()).toHaveLength(1));
      await soon(() => expect(listener.health()).toContain("waiting=0"));
      await server.world.host.settled();
      const deletes = () =>
        server.gateway.happen("MESSAGE_DELETE", { id: message.id, channel_id: DIRECT });
      /** As the program does it: what it was given is all that the next one has. */
      const restarts = async () => {
        sessionFile(folder).save(listener.session());
        listener.stop();
        await listener.done;
        const next = server.listen({ session: sessionFile(folder).load() });
        await server.ready(next);
        return next;
      };
      return { deletes, listener, message, restarts };
    };

    it("#6435: a message deleted after it is taken back, and its ids alone were kept for that", async () => {
      const { deletes, message, restarts } = await waits();
      const next = await restarts();
      const [name] = readdirSync(folder);
      const kept = readFileSync(join(folder, name!), "utf8");
      const { recent, ...session } = JSON.parse(kept) as Resume;
      const at = Number(BigInt(message.id) >> 22n) + 1_420_070_400_000;
      expect(recent).toEqual([{ id: message.id, user: BEA, channel: DIRECT, server: null, at }]);
      expect(Object.keys(session).toSorted()).toEqual(["id", "me", "seen", "seq", "url"]);
      expect(kept).not.toContain("canary");
      deletes();
      await soon(() => expect(server.world.waiting()).toEqual([]));
      await soon(() => expect(next.health()).toContain("waiting=0"));
      await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([]));
    });

    it("#6435: a message is taken back also where the machine's clock is behind", async () => {
      const { deletes } = await waits({ behind: 5 * MINUTE });
      deletes();
      await soon(() => expect(server.world.waiting()).toEqual([]));
    });

    it("#6435: a deletion the service hadn't heard of before it is told after it", async () => {
      const { deletes, listener, restarts } = await waits();
      server.world.host.lost.add("takeBack");
      deletes();
      await soon(() => expect(listener.health()).toContain("waiting=1"));
      await soon(() => expect(server.world.lines).toContain("A message wasn't taken."));
      server.world.host.lost.delete("takeBack");
      const next = await restarts();
      await soon(() => expect(server.world.waiting()).toEqual([]));
      await soon(() => expect(next.health()).toMatch(/heard=0 .*waiting=0/));
      await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([]));
    });

    it.each([
      ["a moment", 0],
      ["longer than a question waits", 2 * MINUTE],
    ])(
      "#6435: of what was written while it was away for %s, a deleted message is never answered or mentioned",
      async (_, ms) => {
        const engine = await server.engine();
        await server.link(engine, "direct");
        const first = server.listen();
        await server.ready(first);
        sessionFile(folder).save(first.session());
        first.stop();
        await first.done;
        const [gone, stays] = [server.direct("canary-gone"), server.direct("canary-stays")];
        server.gateway.happen("MESSAGE_CREATE", gone);
        server.gateway.happen("MESSAGE_CREATE", stays);
        server.gateway.happen("MESSAGE_DELETE", { id: gone.id, channel_id: DIRECT });
        server.world.still();
        server.world.pass(ms);
        // The service is there first, and Discord takes its time over what was missed.
        server.gateway.control.replays = false;
        const next = server.listen({ session: sessionFile(folder).load() });
        await soon(() => expect(next.health()).toContain("service=1"));
        await soon(() => expect(server.gateway.said.at(-1)?.op).toBe(6));
        server.gateway.replay(2);
        await soon(() => expect(next.health()).toContain("heard=2"));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(engine.deliveries).toEqual([]);
        expect(server.gateway.asked).toEqual([]);
        server.gateway.replay();
        await server.ready(next);
        const lines = () => server.gateway.asked.filter(({ body }) => body.nonce !== undefined);
        if (ms === 0)
          await soon(() => expect(engine.deliveries).toMatchObject([{ eventId: stays.id }]));
        else
          await soon(() =>
            expect(lines()).toMatchObject([
              { body: { content: LINES.serverCouldnt(), nonce: stays.id } },
            ]),
          );
        await soon(() => expect(next.health()).toContain("waiting=0"));
        await server.world.host.settled();
        expect(engine.deliveries).toHaveLength(ms === 0 ? 1 : 0);
        expect(JSON.stringify(server.gateway.asked)).not.toContain(gone.id);
      },
    );

    it("#6435: someone who asked too often while it was away reads that once, and not for a message they deleted", async () => {
      const engine = await server.engine();
      await server.link(engine, "direct");
      const first = server.listen();
      await server.ready(first);
      const session = first.session();
      first.stop();
      await first.done;
      server.world.still();
      const eve = { author: { id: EVE }, channel_id: "610000000000000002" };
      // One minute's worth of each, and one more.
      for (let one = 0; one < 40; one += 1) {
        server.gateway.happen("MESSAGE_CREATE", server.direct("again"));
        server.gateway.happen("MESSAGE_CREATE", server.direct("again", eve));
      }
      const [gone, stays] = [server.direct("one more"), server.direct("one more", eve)];
      server.gateway.happen("MESSAGE_CREATE", gone);
      server.gateway.happen("MESSAGE_CREATE", stays);
      server.gateway.happen("MESSAGE_DELETE", { id: gone.id, channel_id: DIRECT });
      server.gateway.control.replays = false;
      const next = server.listen({ session });
      await soon(() => expect(server.gateway.said.at(-1)?.op).toBe(6));
      server.gateway.replay(82);
      await soon(() => expect(next.health()).toContain("heard=80"));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(server.gateway.asked).toEqual([]);
      server.gateway.replay();
      await soon(() =>
        expect(server.gateway.texts(eve.channel_id)).toContain(LINES.serverCouldnt()),
      );
      expect(server.gateway.texts(DIRECT)).not.toContain(LINES.serverCouldnt());
    });

    it("#6435: a deletion is told also after a second restart, from before Discord had sent anything again", async () => {
      const { deletes, listener } = await waits();
      // The service took the question, and the first listener was stopped before it heard so.
      const session = listener.session()!;
      const { seen } = session;
      sessionFile(folder).save({ ...session, seq: session.seq - 1 });
      listener.stop();
      await listener.done;
      deletes();
      server.gateway.control.replays = false;
      const second = server.listen({ session: sessionFile(folder).load() });
      await soon(() => expect(server.gateway.said.at(-1)?.op).toBe(6));
      expect(second.session()).toMatchObject({ seq: seen - 1, seen });
      sessionFile(folder).save(second.session());
      second.stop();
      await second.done;
      server.gateway.control.replays = true;
      const third = server.listen({ session: sessionFile(folder).load() });
      await server.ready(third);
      await soon(() => expect(server.world.waiting()).toEqual([]));
      await soon(() => expect(third.health()).toContain("waiting=0"));
      await server.world.host.settled();
      expect(server.gateway.texts(DIRECT)).toEqual([]);
    });

    it("#6435: ids are neither saved nor used once their three minutes are over", async () => {
      const { deletes, listener } = await waits();
      server.world.still();
      const session = listener.session()!;
      expect(session.recent).toHaveLength(1);
      listener.stop();
      await listener.done;
      // The second is a clock that was set back.
      for (const ms of [3 * MINUTE, -4 * MINUTE]) {
        server.world.pass(ms);
        const next = server.listen({ session });
        expect(next.session()!.recent).toEqual([]);
        await server.ready(next);
        const { s } = deletes();
        await soon(() => expect(next.session()!.seen).toBe(s));
        expect(next.health()).toContain("waiting=0");
        next.stop();
        await next.done;
        server.world.pass(-ms);
      }
      expect(server.world.waiting()).toHaveLength(1);
    });
  });

  it("#4187: neither side takes a call or a message that isn't on the list", async () => {
    const at = { channel: CHANNEL, message: "1" };
    expect(callOf({ call: "remove", ...at, extra: "x" })).toEqual({ call: "remove", ...at });
    // Where the button leads is the listener's own to say.
    const line = { call: "post", channel: CHANNEL, content: "x" };
    const open = { press: "open", url: "https://example.com" };
    expect(callOf({ ...line, button: open })).toEqual({ ...line, button: { press: "open" } });
    const once = { call: "post", channel: CHANNEL, content: "x", nonce: "a".repeat(25) };
    expect(callOf({ ...once, extra: "x" })).toEqual(once);
    for (const call of [
      { call: "ban", ...at },
      { call: "post", channel: "../guilds", content: "x" },
      { call: "post", channel: CHANNEL, content: "x".repeat(2_001) },
      { call: "post", channel: CHANNEL, content: " " },
      { ...once, nonce: "a".repeat(26) },
      { ...once, nonce: "a b" },
      { ...once, nonce: 1 },
      { call: "post", channel: CHANNEL, content: "x", button: { press: "post", id: "a" } },
      { call: "edit", channel: CHANNEL, message: "1/../2", content: "x" },
      { call: "thread", ...at, name: "" },
      { call: "file", channel: CHANNEL, name: 'a"b', size: 1 },
      { call: "file", channel: CHANNEL, name: "a", size: 21 * 1024 * 1024 },
    ])
      expect(callOf(call)).toBeNull();
    expect(await server.world.host.listener.call({ call: "ban", ...at } as never)).toEqual({
      ok: false,
      why: "refused",
    });
    const heard = { id: "1", user: BEA, channel: DIRECT, server: null, text: "x", files: [] };
    expect(heardOf({ ...heard, more: 1 })).toEqual(heard);
    expect(heardOf({ ...heard, user: "someone" })).toBeNull();
    expect(heardOf({ ...heard, text: "x".repeat(4_001) })).toBeNull();
  });

  it("#5485: a server is named by its id alone when the service asks what it is called", () => {
    const call = { call: "server", server: "500000000000000001" };
    expect(callOf({ ...call, channel: CHANNEL, extra: "x" })).toEqual(call);
    for (const id of [undefined, 5, "", "@me", "1/roles", "../users/@me"])
      expect(callOf({ call: "server", server: id })).toBeNull();
  });

  it("#4187: a service that was taken over gets no other call, and no signature for another place", async () => {
    const taken = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    try {
      await new Promise((resolve) => taken.once("listening", resolve));
      const { port } = taken.address() as AddressInfo;
      const said: Record<string, unknown>[] = [];
      let origin = "https://elsewhere.example.com";
      const at = { channel: CHANNEL, message: "1" };
      const calls = [
        { call: "ban", ...at },
        { call: "remove", channel: `${CHANNEL}/../../guilds/1`, message: "1" },
        { call: "post", channel: CHANNEL, content: "x", button: { press: "post", id: "card-1" } },
        { call: "post", channel: CHANNEL, content: "x", embeds: [{ image: { url: "https://x" } }] },
      ];
      taken.on("connection", (socket) => {
        socket.on("error", () => {});
        socket.on("message", (data) => {
          if (data.toString() === "ping") return;
          const frame = JSON.parse(data.toString()) as Record<string, unknown>;
          said.push(frame);
          if (frame.t !== "listener") return;
          socket.send(JSON.stringify({ t: "ready" }));
          calls.forEach((call, id) => {
            socket.send(JSON.stringify({ t: "call", id: `c${id}`, call }));
          });
        });
        const hello = { t: "hello", protocol: CHAT_PROTOCOL, origin, nonce: "nonce" };
        origin = "https://chat.example.com";
        socket.send(JSON.stringify(hello));
      });
      server.listen({ port });
      await soon(() => expect(said).toHaveLength(1 + calls.length));
      // The first connection named another place, so nothing was signed there.
      expect(said.filter(({ t }) => t === "listener")).toHaveLength(1);
      expect(server.world.lines.filter((line) => line.includes("connection ended"))).toHaveLength(
        1,
      );
      for (const id of ["c0", "c1", "c2"])
        expect(said).toContainEqual({ t: "answer", id, answer: { ok: false, why: "refused" } });
      expect(server.gateway.asked).toEqual([
        {
          call: `POST /channels/${CHANNEL}/messages`,
          body: { content: "x", allowed_mentions: { parse: [] }, flags: 4, components: [] },
        },
      ]);
    } finally {
      for (const one of taken.clients) one.terminate();
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it("#4187: Discord's limits are kept, and a refused login is never used again", async () => {
    let now = 0;
    const answers: Response[] = [];
    const asked: string[] = [];
    const posts = createPosts({
      login: LOGIN,
      origin: "https://chat.example",
      now: () => now,
      fetch: (async (url: string) => {
        asked.push(url);
        return answers.shift() ?? Response.json({ id: "5" });
      }) as typeof fetch,
    });
    const post = (channel = "1") => posts.call({ call: "post", channel, content: "x" });
    const spent = { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2" };
    answers.push(Response.json({ id: "5" }, { headers: spent }));
    expect(await post()).toEqual({ ok: true, value: { id: "5" } });
    expect(await post()).toEqual({ ok: false, why: "slow-down", retryAfterMs: 2_000 });
    expect(await post("2")).toMatchObject({ ok: true });
    now = 2_000;
    expect(await post()).toMatchObject({ ok: true });
    const global = { "retry-after": "3", "x-ratelimit-global": "true" };
    answers.push(new Response("{}", { status: 429, headers: global }));
    expect(await post()).toMatchObject({ why: "slow-down", retryAfterMs: 3_000 });
    expect(await post("2")).toMatchObject({ why: "slow-down" });
    now = 6_000;
    answers.push(new Response("{}", { status: 401 }));
    expect(await post()).toMatchObject({ ok: false });
    const before = asked.length;
    expect(await post("2")).toMatchObject({ ok: false });
    expect(await posts.gateway()).toBe("refused");
    expect(asked).toHaveLength(before);
  });

  it("#4187: a file of a reply goes through in pieces, whole or not at all", async () => {
    const own = engineKey();
    const engine = await server.world.engine({}, own);
    await server.link(engine, "direct");
    await server.ready(server.listen());
    say("send it");
    const delivery = await engine.seen("event");
    const size = 3 * 1024 * 1024 + 7;
    const given = (sendId: string, threadId = delivery.threadId) => ({
      name: "plan.pdf",
      size: String(size),
      send: JSON.stringify({ sendId, at: server.world.now(), threadId }),
    });
    const path = chatFilePath("link-1");
    const post = async (sendId: string, bytes = size, threadId?: string) => {
      const answer = await server.world.file(
        own,
        "POST",
        path,
        given(sendId, threadId),
        new Uint8Array(bytes).fill(7),
      );
      return { status: answer.status, value: answer.ok ? await answer.json() : null };
    };
    expect(await post("send-1")).toEqual({ status: 200, value: { outcome: "posted" } });
    expect(server.gateway.files).toEqual([
      { channel: DIRECT, name: "plan.pdf", size, sum: 7 * size },
    ]);
    expect(await post("send-1")).toEqual({ status: 200, value: { outcome: "posted" } });
    // Nowhere but where its person was heard.
    expect((await post("send-2", size, CHANNEL)).status).toBe(400);
    expect(await post("send-3", size - 9)).toEqual({
      status: 200,
      value: { outcome: "uncertain" },
    });
    expect(server.gateway.files).toHaveLength(1);
    // Neither side keeps or says what it is called.
    const kept = [server.world.host.everything(), server.world.lines];
    expect(JSON.stringify(kept)).not.toContain("plan.pdf");
    // Another one goes through after the one that was cut.
    expect(await post("send-4")).toEqual({ status: 200, value: { outcome: "posted" } });
    expect(server.gateway.files).toHaveLength(2);
  });

  it("#4187: files go side by side, and a slow one holds up nobody but its own engine", async () => {
    const theirs = "610000000000000002";
    const [mine, other] = [await server.engine(), await server.engine()];
    await server.link(mine, "direct");
    await server.link(other, "direct", "link-2", EVE);
    await server.ready(server.listen());
    say("send it");
    const eve = { author: { id: EVE }, channel_id: theirs };
    server.gateway.happen("MESSAGE_CREATE", server.direct("send it", eve));
    await Promise.all([mine.seen("event"), other.seen("event")]);
    const service = server.world.host.listener;
    const given = { name: "plan.pdf", size: 18 };
    const bea = {
      ...given,
      installationId: `discord:${BEA}`,
      engineId: mine.id,
      linkId: "link-1",
      threadId: DIRECT,
    };
    const eves = {
      ...given,
      installationId: `discord:${EVE}`,
      engineId: other.id,
      linkId: "link-2",
      threadId: theirs,
    };
    const whole = (byte: number) => new Blob([new Uint8Array(18).fill(byte)]).stream();
    let more!: ReadableStreamDefaultController<Uint8Array>;
    const slow = new ReadableStream<Uint8Array>({ start: (out) => void (more = out) });
    more.enqueue(new Uint8Array(9).fill(1));
    const first = service.file(bea, slow);
    const second = service.file(bea, whole(2));
    // One goes and one waits. A third would only pile up.
    expect(await service.file(bea, whole(3))).toEqual({ ok: false, why: "slow-down" });
    expect(await service.file(eves, whole(5))).toMatchObject({ ok: true });
    expect(server.gateway.files).toMatchObject([{ channel: theirs, size: 18, sum: 90 }]);
    more.enqueue(new Uint8Array(9).fill(1));
    more.close();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    // Not a byte of one is in another.
    expect(server.gateway.files.slice(1)).toMatchObject([
      { channel: DIRECT, size: 18, sum: 18 },
      { channel: DIRECT, size: 18, sum: 36 },
    ]);
  });

  it("#4187: a listener that has signed in leaves no timer that would keep its room awake", async () => {
    vi.useFakeTimers();
    try {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const frames: ToListener[] = [];
      const closed: number[] = [];
      const socket: RoomSocket = {
        state: null,
        send: (data) => void frames.push(JSON.parse(String(data))),
        close: (code) => void closed.push(code),
      };
      const listenerKey = publicKey.export({ format: "jwk" }).x!;
      const settings = { origin: "https://chat.example.com", discord: { listenerKey } };
      const room = new ListenerRoom(
        { now: Date.now, settings } as never,
        {
          sockets: () => [socket],
          after(ms: number, then: () => void) {
            const timer = setTimeout(then, ms);
            return () => clearTimeout(timer);
          },
        } as never,
      );
      room.opened(socket);
      expect(vi.getTimerCount()).toBe(1);
      const [hello] = frames;
      if (hello?.t !== "hello") throw new Error("The service speaks first.");
      const text = listenerSignInText(hello);
      const signature = sign(null, Buffer.from(text), privateKey).toString("base64url");
      const { protocol } = hello;
      await room.message(socket, JSON.stringify({ t: "listener", protocol, signature }));
      expect(frames.at(-1)).toEqual({ t: "ready" });
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(closed).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4187: a file whose engine sends no more is cut, and one that only drips has an end", async () => {
    vi.useFakeTimers();
    try {
      const frames: { t: string; id: string }[] = [];
      const settings = { origin: "https://chat.example.com", discord: { listenerKey: "key" } };
      const listener = `key ${CHAT_PROTOCOL} ${settings.origin}`;
      const socket: RoomSocket = {
        state: { id: "socket", nonce: "", signed: true, at: 0, listener },
        send(data) {
          if (typeof data === "string") frames.push(JSON.parse(data));
          // Discord takes each piece at once.
          else void room.message(socket, JSON.stringify({ t: "more", id: readPiece(data).id }));
        },
        close: () => {},
      };
      const room = new ListenerRoom(
        {
          now: Date.now,
          settings,
          installation: () => ({ heardFile: async () => DIRECT }),
        } as never,
        { sockets: () => [socket] } as never,
      );
      const given = {
        installationId: `discord:${BEA}`,
        engineId: "engine",
        linkId: "link-1",
        threadId: DIRECT,
        name: "plan.pdf",
        size: 1_000,
      };
      const silent = room.file(given, new ReadableStream());
      await vi.advanceTimersByTimeAsync(29_000);
      expect(frames).toMatchObject([{ t: "call" }]);
      await vi.advanceTimersByTimeAsync(2_000);
      const { id } = frames[0]!;
      expect(frames.slice(1)).toEqual([{ t: "cut", id }]);
      await room.message(socket, JSON.stringify({ t: "answer", id, answer: { ok: null } }));
      expect(await silent).toEqual({ ok: null });

      let drip: ReturnType<typeof setInterval> | undefined;
      const dripping = room.file(
        given,
        new ReadableStream<Uint8Array>({
          start: (out) => void (drip = setInterval(() => out.enqueue(new Uint8Array(1)), 1_000)),
          cancel: () => clearInterval(drip),
        }),
      );
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(await dripping).toEqual({ ok: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4187: a file that waits its turn isn't posted once its link is over", async () => {
    const own = engineKey();
    const engine = await server.world.engine({}, own);
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    say("send it");
    const { threadId } = await engine.seen("event");
    const body = () =>
      new ReadableStream<Uint8Array>({ start: (out) => out.enqueue(new Uint8Array(9)) });
    const given = {
      installationId: `discord:${BEA}`,
      engineId: engine.id,
      linkId: "link-1",
      threadId,
      name: "plan.pdf",
      size: 9,
    };
    await soon(() => expect(listener.health()).toContain("asked=1"));
    const service = server.world.host.listener;
    const [first, second] = [
      service.file({ ...given, size: 18 }, body()),
      service.file(given, body()),
    ];
    await soon(() => expect(listener.health()).toContain("asked=2"));
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    // The first one never ends by itself. It goes with the listener's connection.
    listener.stop();
    expect(await first).toEqual({ ok: null });
    expect(await second).toEqual({ ok: false, why: "not-linked" });
    expect(server.gateway.files).toEqual([]);
  });
});

describe("The listener's settings", () => {
  it("#4187: each secret is a file that only its user may read, and no line says what is in it", () => {
    const folder = mkdtempSync(join(tmpdir(), "listener-"));
    try {
      const login = join(folder, "login");
      const key = join(folder, "key");
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      writeFileSync(login, `${LOGIN}\n`, { mode: 0o600 });
      writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
      const env = {
        CHAT_ORIGIN: "https://chat.example.com/",
        CHAT_LISTENER_LOGIN_FILE: login,
        CHAT_LISTENER_KEY_FILE: key,
      };
      const settings = readSettings(env);
      expect(settings).toMatchObject({ origin: "https://chat.example.com", login: LOGIN });
      expect(settings.publicKey).toBe(publicKey.export({ format: "jwk" }).x);
      expect(() => readSettings({ ...env, CHAT_ORIGIN: "http://chat.example.com" })).toThrow(
        "https",
      );
      expect(() => readSettings({ ...env, CHAT_LISTENER_KEY_FILE: login })).toThrow(
        /^(?!.*canary)/,
      );
      chmodSync(login, 0o640);
      expect(() => readSettings(env)).toThrow("others may read");
      expect(() => readSettings({})).toThrow("CHAT_ORIGIN is not set");

      const file = sessionFile(folder);
      expect(file.load()).toBeNull();
      const recent = [{ id: "1", user: BEA, channel: DIRECT, server: null, at: 5 }];
      const session = { id: "session-1", url: "wss://again.discord.gg", seq: 4, me: "9", seen: 6 };
      file.save({ ...session, recent });
      expect(sessionFile(folder).load()).toEqual({ ...session, recent });
      file.save(null);
      expect(file.load()).toBeNull();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

it.each(["stop", "gateway"])(
  "#5897: a quiet listener releases both counts, authors and hourly notices, then stops its timer (%s)",
  async (how) => {
    const { world, gateway } = server;
    world.still();
    const intervals = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    const limits = vi.spyOn(room, "minuteLimit");
    const deleted = vi.spyOn(ServiceLink.prototype, "takeBack");
    try {
      const listener = server.listen();
      const counts = limits.mock.results.map(
        ({ value }) => value as ReturnType<typeof room.minuteLimit>,
      );
      expect(counts).toHaveLength(2);
      for (const [index, count] of counts.entries()) {
        const [max] = limits.mock.calls[index]!;
        for (let i = 0; i < max; i++) count("one");
        expect(count("one")).toBe(false);
      }
      const minute = intervals.mock.calls.findIndex(([, ms]) => ms === MINUTE);
      const tick = intervals.mock.calls[minute]![0] as () => void;
      const timer = intervals.mock.results[minute]!.value;
      await server.ready(listener);
      const first = server.direct("hello");
      gateway.happen("MESSAGE_CREATE", first);
      const line = LINES.notLinked();
      await soon(() => expect(gateway.texts(DIRECT)).toEqual([line]));
      // Only the timer sees the later time. Reading a count or receiving a message can't expire it.
      const idle = (ms: number) => {
        world.pass(ms);
        tick();
        world.pass(-ms);
      };
      idle(MINUTE);
      expect(counts.map((count) => count("one"))).toEqual([true, false]);
      idle(3 * MINUTE);
      gateway.happen("MESSAGE_DELETE", { id: first.id });
      say("again");
      await soon(() => expect(listener.health()).toMatch(/heard=2 asked=2 /));
      await world.host.settled();
      expect(deleted).not.toHaveBeenCalled();
      expect(gateway.texts(DIRECT)).toEqual([line]);
      idle(60 * MINUTE);
      say("again");
      await soon(() => expect(gateway.texts(DIRECT)).toEqual([line, line]));
      idle(room.DAY);
      expect(counts[1]!("one")).toBe(true);
      expect(cleared).not.toHaveBeenCalledWith(timer);
      if (how === "stop") listener.stop();
      else gateway.cut(4004);
      await listener.done;
      expect(cleared).toHaveBeenCalledWith(timer);
    } finally {
      deleted.mockRestore();
      limits.mockRestore();
      intervals.mockRestore();
      cleared.mockRestore();
    }
  },
);
