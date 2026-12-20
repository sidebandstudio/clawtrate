import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import {
  computerInvitation,
  computerLaunch,
  installedOffers,
} from "../src/main/computer-launch.ts";
import { tempDir } from "../../../test/temp-dir.ts";

afterEach(() => {
  vi.useRealTimers();
});

function desktop(hidden = true, invitation = "rStart1") {
  const quit = vi.fn();
  let done: (() => void) | undefined;
  const cancel = vi.fn(() => done!());
  const connect = vi.fn((_socket, finish) => {
    done = finish;
    return cancel;
  });
  const show = vi.fn();
  const host = computerLaunch(hidden ? invitation : null, connect, show, quit);
  let names: string[] | null = [];
  let changed: () => void;
  let lost: () => void;
  const unwatch = vi.fn();
  const claim = vi.fn(async () => new PassThrough());
  const offers = {
    names: () => names,
    claim,
    watch: vi.fn((next: () => void, failed: () => void) => {
      changed = next;
      lost = failed;
      return unwatch;
    }),
  };
  const arrive = (name: string) => {
    names = [name];
  };
  const invite = async (name = "r123456") => {
    arrive(name);
    changed();
    await Promise.resolve();
  };
  return {
    quit,
    connect,
    cancel,
    show,
    claim,
    host,
    offers,
    fail: () => lost(),
    list: (next: string[] | null) => {
      names = next;
    },
    arrive,
    invite,
    end: () => done!(),
    unwatch,
  };
}

it("#3348: only a single Mac invitation can select a windowless launch", () => {
  expect(computerInvitation(["app", "--computer-link=r012aBc"])).toBe("r012aBc");
  for (const args of [
    [],
    ["--computer-link"],
    ["--computer-link=yes"],
    ["--computer-link=r12345"],
    ["--computer-link=r1234567"],
    ["--computer-link=r12/456"],
    ["--computer-link=r../abc"],
    ["--computer-link=r123456", "file"],
    ["--", "--computer-link=r123456"],
    ["--computer-link", "file"],
  ])
    expect(computerInvitation(["app", ...args])).toBeNull();
});

it.each(["visible", "hidden"])(
  "#3348: Stop leaves no invitation for a replacement %s Mac app",
  async (launch) => {
    const first = desktop(true, "rFirst1");
    first.arrive("rFirst1");
    first.host.listen(first.offers);
    await first.invite("rLater1");
    expect(first.connect).toHaveBeenCalledOnce();
    first.end();
    expect(first.quit).toHaveBeenCalledOnce();

    const next = desktop(launch === "hidden", "rNew001");
    next.list(launch === "hidden" ? ["rLater1", "rNew001"] : ["rLater1"]);
    next.host.listen(next.offers);
    await Promise.resolve();
    if (launch === "visible") {
      expect(next.claim).not.toHaveBeenCalled();
      await next.invite("rNew001");
    }
    expect(next.claim.mock.calls).toEqual([["rNew001"]]);
    expect(next.connect).toHaveBeenCalledOnce();
    next.host.close();
  },
);

it.each(["before", "after"])(
  "#3348: opening the desktop %s the initial scan keeps its one invitation for one attempt",
  async (when) => {
    const f = desktop();
    f.list(["rOther1", "rStart1"]);
    if (when === "before") f.host.open();
    f.host.listen(f.offers);
    if (when === "after") f.host.open();
    await Promise.resolve();
    expect(f.claim.mock.calls).toEqual([["rStart1"]]);
    f.list([]);
    f.end();
    await f.invite("rStart1");
    expect(f.connect).toHaveBeenCalledOnce();
    await f.invite("rFresh1");
    expect(f.connect).toHaveBeenCalledTimes(2);
    f.host.close();
  },
);

it("#3348: a cold Mac invitation that expires before a complete scan cannot come back", async () => {
  vi.useFakeTimers();
  const f = desktop();
  f.list(null);
  f.host.listen(f.offers);
  await f.invite("rOlder1");
  await f.invite("rStart1");
  vi.advanceTimersByTime(8000);
  expect(f.claim).not.toHaveBeenCalled();
  expect(f.quit).toHaveBeenCalledOnce();
});

it("#3348: an awake Mac recovers a lost watch without reviving old invitations", async () => {
  vi.useFakeTimers();
  const f = desktop(false);
  f.host.listen(f.offers);
  await f.invite("rActive");
  const [changed, lost] = f.offers.watch.mock.calls[0]!;
  lost();
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.unwatch).toHaveBeenCalledOnce();
  f.offers.watch.mockImplementationOnce(() => {
    throw new Error("Directory still unavailable");
  });
  vi.advanceTimersByTime(1000);
  f.arrive("rDuring");
  vi.advanceTimersByTime(1000);
  expect(f.offers.watch).toHaveBeenCalledTimes(3);
  f.arrive("rFresh1");
  changed();
  lost();
  expect(f.claim).toHaveBeenCalledOnce();
  await f.invite("rFresh1");
  expect(f.claim.mock.calls).toEqual([["rActive"], ["rFresh1"]]);
  expect(f.connect).toHaveBeenCalledTimes(2);
  expect(f.quit).not.toHaveBeenCalled();
  f.host.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["quit", "lock", "local Stop"])(
  "#3348: %s outranks a delayed Mac watch recovery and an earlier claim",
  async (event) => {
    vi.useFakeTimers();
    const f = desktop(false);
    const pending = Promise.withResolvers<PassThrough>();
    f.claim.mockReturnValueOnce(pending.promise);
    f.host.listen(f.offers);
    await f.invite("rFirst1");
    f.fail();
    if (event === "quit") f.host.close();
    if (event === "lock") f.host.lock(true);
    if (event === "local Stop") {
      const local = f.host.embedded(() => ({ perform: vi.fn(), close: vi.fn() }));
      local.activity!({ kind: "bot", name: "Otto", stop: vi.fn() });
    }
    vi.advanceTimersByTime(5000);
    expect(f.offers.watch).toHaveBeenCalledOnce();
    f.arrive("rDuring");
    if (event === "lock") f.host.lock(false);
    if (event === "local Stop") f.show.mock.lastCall![0]!.stop();
    f.host.listen(f.offers);
    const late = new PassThrough();
    pending.resolve(late);
    await f.invite("rDuring");
    expect(late.destroyed).toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
    await f.invite("rFresh1");
    expect(f.connect).toHaveBeenCalledTimes(Number(event !== "quit"));
    f.host.close();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("#3348: the installed app reads offers only from its own complete native module", () => {
  const root = tempDir("module-");
  const dir = join(root, "Contents", "Resources");
  const directory = vi.fn(() => root);
  const unexpected = vi.fn();
  expect(installedOffers("Resources", unexpected)).toBeNull();
  expect(unexpected).not.toHaveBeenCalled();
  expect(
    installedOffers(dir, () => {
      throw new Error("unavailable");
    }),
  ).toBeNull();
  expect(
    installedOffers(dir, (loader) => {
      loader.exports = { directory };
    }),
  ).toBeNull();
  expect(directory).not.toHaveBeenCalled();
  const load = vi.fn((loader: { exports: unknown }) => {
    loader.exports = { directory, accept: async () => null };
  });
  expect(installedOffers(dir, load)?.names()).toEqual([]);
  expect(load).toHaveBeenCalledWith(
    expect.anything(),
    join(root, "Contents", "Helpers", "ClawtrateLink.node"),
  );
  expect(directory).toHaveBeenCalledOnce();
});

it("#3348: a missing or expired invitation quits only a background launch", () => {
  vi.useFakeTimers();
  for (const hidden of [true, false]) {
    const empty = desktop(hidden);
    empty.host.listen(null);
    expect(empty.quit).toHaveBeenCalledTimes(Number(hidden));
    const stalled = desktop(hidden);
    stalled.host.listen(stalled.offers);
    vi.advanceTimersByTime(8001);
    expect(stalled.quit).toHaveBeenCalledTimes(Number(hidden));
    expect(stalled.unwatch).toHaveBeenCalledTimes(Number(hidden));
    stalled.host.close();
    expect(stalled.unwatch).toHaveBeenCalledOnce();
    expect(stalled.connect).not.toHaveBeenCalled();
    expect(stalled.show).not.toHaveBeenCalled();
  }
});

it("#3348: the first verified connection keeps a background launch alive until it ends", async () => {
  vi.useFakeTimers();
  const f = desktop();
  f.host.listen(f.offers);
  await f.invite();
  vi.advanceTimersByTime(30_000);
  expect(f.connect).toHaveBeenCalledOnce();
  expect(f.quit).not.toHaveBeenCalled();
  f.end();
  expect(f.quit).toHaveBeenCalledOnce();
  expect(f.unwatch).toHaveBeenCalledOnce();
  expect(f.host.open()).toBe(false);
  f.host.close();
  expect(f.quit).toHaveBeenCalledOnce();
});

it("#3348: a failed invitation watch cannot strand the background app or close an opened one", () => {
  for (const hidden of [true, false]) {
    const f = desktop(hidden);
    f.host.listen({
      ...f.offers,
      watch(_changed, failed) {
        failed();
        return f.unwatch;
      },
    });
    expect(f.quit).toHaveBeenCalledTimes(Number(hidden));
    expect(f.unwatch).toHaveBeenCalledOnce();
    expect(f.connect).not.toHaveBeenCalled();
    f.host.close();
    expect(f.unwatch).toHaveBeenCalledOnce();
  }
});

it.each(["before", "during"])(
  "#3348: opening the desktop %s a connection keeps the same app when it ends",
  async (when) => {
    vi.useFakeTimers();
    const f = desktop();
    f.host.listen(f.offers);
    if (when === "before") expect(f.host.open()).toBe(true);
    await f.invite();
    if (when === "during") expect(f.host.open()).toBe(true);
    expect(f.host.hidden).toBe(false);
    expect(f.host.open()).toBe(false);
    expect(f.cancel).not.toHaveBeenCalled();
    f.end();
    vi.advanceTimersByTime(10_000);
    expect(f.quit).not.toHaveBeenCalled();
    await f.invite("r567890");
    expect(f.connect).toHaveBeenCalledTimes(2);
    f.host.close();
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.unwatch).toHaveBeenCalledOnce();
    expect(f.quit).not.toHaveBeenCalled();
  },
);

it.each(["lock", "sleep"] as const)(
  "#3348: a background Mac closes on %s even if the invitation is pending",
  async (event) => {
    const f = desktop();
    const pending = Promise.withResolvers<PassThrough>();
    f.claim.mockReturnValueOnce(pending.promise);
    f.host.listen(f.offers);
    await f.invite();
    f.host[event](true);
    expect(f.quit).toHaveBeenCalledOnce();
    const late = new PassThrough();
    pending.resolve(late);
    await Promise.resolve();
    expect(late.destroyed).toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
    f.host[event](false);
    expect(f.unwatch).toHaveBeenCalledOnce();
  },
);

it("#3348: a local app accepts new invitations only after both wake and unlock", async () => {
  const f = desktop(false);
  f.host.listen(f.offers);
  await f.invite();
  f.host.sleep(true);
  f.host.lock(true);
  expect(f.cancel).toHaveBeenCalledOnce();
  expect(f.quit).not.toHaveBeenCalled();
  f.host.sleep(false);
  await f.invite("rlocked");
  expect(f.claim).toHaveBeenCalledOnce();
  f.host.lock(false);
  await f.invite("rlocked");
  expect(f.claim).toHaveBeenCalledOnce();
  await f.invite("rabcdef");
  expect(f.connect).toHaveBeenCalledTimes(2);
  f.host.close();
  expect(f.cancel).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  "#3348: local Stop discards both pending and unseen invitations with another offer during local work (%s)",
  async (during) => {
    const f = desktop(false);
    const local = f.host.embedded(() => ({ perform: vi.fn(), close: vi.fn() }));
    const pending = Promise.withResolvers<PassThrough>();
    f.claim.mockReturnValueOnce(pending.promise);
    f.host.listen(f.offers);
    await f.invite();
    const stopped = vi.fn();
    local.activity!({ kind: "bot", name: "Otto", stop: stopped });
    if (during) await f.invite("rduring");
    f.arrive("runseen");
    f.show.mock.calls[0]![0].stop();
    expect(stopped).toHaveBeenCalledOnce();
    const late = new PassThrough();
    pending.resolve(late);
    await Promise.resolve();
    await f.invite("runseen");
    expect(late.destroyed).toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.claim).toHaveBeenCalledOnce();
    await f.invite("rfresh1");
    expect(f.connect).toHaveBeenCalledOnce();
    f.host.close();
    expect(f.cancel).toHaveBeenCalledOnce();
  },
);
