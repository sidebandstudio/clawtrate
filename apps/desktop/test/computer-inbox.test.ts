import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, type Duplex } from "node:stream";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { computerInbox, desktopOffers, type AttachComputer } from "../src/main/computer-inbox.ts";

function start(initial: string[] = [], attach?: AttachComputer, invitation?: string) {
  let names: string[] | null = invitation ? initial : [];
  let signal: () => void;
  let fail: () => void;
  const detach = vi.fn();
  const idle = vi.fn();
  const stop = vi.fn();
  const sessions: { socket: Duplex; end: () => void }[] = [];
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<Duplex | null>>>();
  const order: string[] = [];
  const claim = vi.fn((name: string) => {
    const decision = Promise.withResolvers<Duplex | null>();
    pending.set(name, decision);
    return decision.promise;
  });
  const inbox = computerInbox(
    {
      watch(changed, failed) {
        order.push("watch");
        signal = changed;
        fail = failed;
        return detach;
      },
      names() {
        order.push("scan");
        return names;
      },
      claim,
    },
    (socket, end) => {
      sessions.push({ socket, end });
      if (attach) return attach(socket, end);
      return () => {
        stop();
        end();
      };
    },
    idle,
    invitation,
  );
  // Only a cold launch selects a pending offer. Concurrent arrivals come
  // through the running app's watch, after it has seen the directory.
  if (!invitation && initial.length) {
    names = initial;
    signal!();
  }

  return {
    inbox,
    claim,
    sessions,
    order,
    stop,
    detach,
    idle,
    offer(next: string[] | null, tell = true) {
      names = next;
      if (tell) signal();
    },
    fail: () => fail(),
    async finish(name: string, result = "valid") {
      const socket = new PassThrough();
      const decision = pending.get(name)!;
      if (result === "error") decision.reject(new Error("unverified"));
      else decision.resolve(result === "valid" ? socket : null);
      await Promise.resolve();
      return socket;
    },
  };
}

it("#3348: a cold app watches before reading and accepts one verified invitation only once", async () => {
  const app = start(["one"], undefined, "one");
  expect(app.order).toEqual(["watch", "scan"]);
  app.offer(["one"]);
  const socket = await app.finish("one");
  app.offer(["one"]);
  expect(app.claim).toHaveBeenCalledTimes(1);
  expect(app.sessions[0]?.socket).toBe(socket);
  app.sessions[0]!.end();
  expect(socket.destroyed).toBe(true);
  expect(app.idle).toHaveBeenCalledTimes(1);
  app.offer(["one"]);
  expect(app.claim).toHaveBeenCalledTimes(1);
  app.offer(["two"]);
  const next = await app.finish("two");
  app.sessions[0]!.end();
  expect(next.destroyed).toBe(false);
  app.inbox.close();
  expect(next.destroyed).toBe(true);
  expect(app.detach).toHaveBeenCalledTimes(1);
});

it.each(["null", "error"])(
  "#3348: a %s peer gives no desktop access and a different offer still works",
  async (failure) => {
    const app = start(["bad"]);
    await app.finish("bad", failure);
    app.offer(["bad"]);
    expect(app.sessions).toHaveLength(0);
    app.offer(["bad", "good"]);
    await app.finish("good");
    expect(app.claim.mock.calls).toEqual([["bad"], ["good"]]);
    expect(app.sessions).toHaveLength(1);
    app.inbox.close();
  },
);

it("#3348: Stop drops both a late verified socket and a competing offer whose notice was late", async () => {
  const app = start(["a", "b", "c"]);
  expect(app.claim).toHaveBeenCalledTimes(2);
  const first = await app.finish("b");
  app.offer(["late"], false);
  app.sessions[0]!.end();
  app.offer(["late"]);
  expect(first.destroyed).toBe(true);
  expect((await app.finish("a")).destroyed).toBe(true);
  expect(app.claim.mock.calls).toEqual([["a"], ["b"]]);
  app.offer(["fresh"]);
  await app.finish("fresh");
  expect(app.sessions).toHaveLength(2);
  app.inbox.close();
});

it.each(["Stop", "unlock"])(
  "#3348: an incomplete scan on %s cannot make an old invitation new",
  async (reason) => {
    const app = start(["a", "b"]);
    if (reason === "Stop") await app.finish("a");
    else app.inbox.pause();
    app.offer(null, false);
    if (reason === "Stop") app.sessions[0]!.end();
    else app.inbox.resume();
    app.offer(null);
    app.offer(["old"]);
    expect((await app.finish("b")).destroyed).toBe(true);
    expect(app.claim.mock.calls).toEqual([["a"], ["b"]]);
    app.offer(["old", "fresh"]);
    expect((await app.finish("fresh")).destroyed).toBe(false);
    expect(app.claim.mock.calls.at(-1)).toEqual(["fresh"]);
    app.inbox.close();
  },
);

it("#3348: a fresh invitation waits for a free lookup but an expired one never starts", async () => {
  const app = start(["a", "b"]);
  app.inbox.pause();
  app.offer(["old"], false);
  app.inbox.resume();
  app.offer(["old", "gone", "fresh"]);
  expect(app.claim).toHaveBeenCalledTimes(2);
  app.offer(["old", "fresh"], false);
  expect((await app.finish("a")).destroyed).toBe(true);
  expect(app.claim.mock.calls).toEqual([["a"], ["b"], ["fresh"]]);
  expect((await app.finish("b")).destroyed).toBe(true);
  const socket = await app.finish("fresh");
  expect(app.sessions.map((s) => s.socket)).toEqual([socket]);
  app.inbox.close();
});

it("#3348: an incomplete directory check retires even a lookup already in flight", async () => {
  const app = start(["pending"]);
  app.offer(null);
  expect((await app.finish("pending")).destroyed).toBe(true);
  app.offer(["old"]);
  expect(app.claim.mock.calls).toEqual([["pending"]]);
  expect(app.sessions).toHaveLength(0);
  app.inbox.close();
});

it("#3348: a second lock discards an invitation still waiting for a lookup", async () => {
  const app = start(["a", "b"]);
  app.offer(["a", "b", "waiting"]);
  app.inbox.pause();
  app.inbox.resume();
  await app.finish("b", "error");
  await app.finish("a", "null");
  app.offer(["waiting"]);
  expect(app.claim).toHaveBeenCalledTimes(2);
  app.inbox.close();
});

it.each(["pause", "quit", "watch failure"])(
  "#3348: %s discards a pending connection and cannot resume stale offers",
  async (reason) => {
    const app = start(["early"]);
    if (reason === "pause") app.inbox.pause();
    else if (reason === "quit") app.inbox.close();
    else app.fail();
    app.offer(["left"], false);
    app.inbox.resume();
    app.offer(["left"]);
    expect((await app.finish("early")).destroyed).toBe(true);
    expect(app.sessions).toHaveLength(0);
    expect(app.claim).toHaveBeenCalledTimes(1);
    app.offer(["fresh"]);
    if (reason === "pause") {
      await app.finish("fresh");
      app.inbox.pause();
      app.inbox.pause();
      expect(app.stop).toHaveBeenCalledTimes(1);
    } else expect(app.claim).toHaveBeenCalledTimes(1);
    app.inbox.close();
    expect(app.detach).toHaveBeenCalledTimes(1);
  },
);

it.each(["busy", "failed", "stopped"])(
  "#3348: a %s desktop closes an unused connection immediately",
  async (reason) => {
    const app = start(["a"], (_stream, end) => {
      if (reason === "busy") return null;
      if (reason === "failed") throw new Error("failed");
      end();
      return end;
    });
    expect((await app.finish("a")).destroyed).toBe(true);
    expect(app.idle).toHaveBeenCalledTimes(1);
    app.inbox.close();
  },
);

it("#3348: only marker files are checked in the native directory and no offer works without it", async () => {
  const root = tempDir("clawtrate-offers-");
  const accept = vi.fn(async () => null);
  expect(desktopOffers({ directory: () => null, accept })).toBeNull();
  const offers = desktopOffers({ directory: () => root, accept })!;
  mkdirSync(join(root, "r123456"));
  for (const name of ["x123456", "r", "r1234567", "rqqq-qq"]) writeFileSync(join(root, name), "");
  expect(offers.names()).toEqual([]);
  // Linux counts a folder's times in clock ticks: the marker below could be in the same one.
  utimesSync(root, 1, 1);
  const attach = vi.fn();
  const inbox = computerInbox(offers, attach, vi.fn());
  try {
    writeFileSync(join(root, "rA29k78"), "");
    await vi.waitFor(() => expect(accept).toHaveBeenCalledWith("rA29k78"), { timeout: 4000 });
    expect(attach).not.toHaveBeenCalled();
    for (let at = 0; at < 100; ++at)
      writeFileSync(join(root, "r" + String(at).padStart(6, "0")), "");
    expect(offers.names()).toBeNull();
  } finally {
    inbox.close();
  }
});

it.each([16, 32, 64])(
  "#3348: a directory with %i invitation pairs returns every marker or no snapshot",
  (count) => {
    const root = tempDir("clawtrate-offers-");
    const offers = desktopOffers({ directory: () => root, accept: vi.fn() })!;
    for (let i = 0; i < count; i++) {
      const suffix = String(i).padStart(6, "0");
      mkdirSync(join(root, "c" + suffix));
      writeFileSync(join(root, "r" + suffix), "");
    }
    if (count > 32) expect(offers.names()).toBeNull();
    else expect(offers.names()).toHaveLength(count);
  },
);
