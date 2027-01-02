import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ComputerActivity, ComputerResult } from "@clawtrate/engine";
import { describe, expect, it, vi } from "vitest";
import { computerOnPort, serveComputer } from "../src/engine/computer.ts";
import { computerOwner } from "../src/main/computer-owner.ts";
import type { AttachComputer } from "../src/main/computer-inbox.ts";

function fixture() {
  const end = vi.fn();
  const disconnect = vi.fn();
  const stops: (() => void)[] = [];
  const link = vi.fn<AttachComputer>((_, done) => {
    stops.push(done);
    return () => {
      disconnect();
      done();
    };
  });
  const show = vi.fn<(activity: ComputerActivity | null) => void>();
  const owner = computerOwner(link, show);
  const perform = vi.fn(async () => ({ status: "ready" as const }));
  const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "fixture" }));
  const closed = vi.fn();
  const embedded = owner.embedded(() => ({ perform, preview, close: closed }));
  const actor: ComputerActivity = { kind: "bot", name: "Otto", stop: vi.fn() };
  const stream = new PassThrough();
  const connect = () => owner.attach(stream, end);
  return {
    owner,
    actor,
    connect,
    end,
    embedded,
    show,
    link,
    stops,
    perform,
    preview,
    closed,
    disconnect,
  };
}

const signal = new AbortController().signal;

it("#3348: a local session keeps the Mac until its Stop returns the desktop to idle", async () => {
  const f = fixture();
  f.embedded.activity!(f.actor);
  expect(f.connect()).toBeNull();
  expect(f.link).not.toHaveBeenCalled();
  await f.embedded.perform({ action: "screenshot" }, signal);
  expect(f.perform).toHaveBeenCalledTimes(1);
  f.show.mock.calls[0]![0]!.stop();
  expect(f.actor.stop).toHaveBeenCalledTimes(1);
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.closed).toHaveBeenCalledTimes(1);
  const stop = f.connect();
  expect(stop).toBeTypeOf("function");
  f.show.mock.calls[0]![0]!.stop();
  expect(f.end).not.toHaveBeenCalled();
  stop!();
  expect(f.end).toHaveBeenCalledTimes(1);
});

it("#3348: a paired session blocks another engine, including a local check, view and input", async () => {
  const f = fixture();
  const stop = f.connect();
  expect(f.connect()).toBeNull();
  f.embedded.activity!(f.actor);
  expect(f.actor.stop).toHaveBeenCalledTimes(1);
  expect(f.show).not.toHaveBeenCalled();
  for (const action of [{ action: "check" }, { action: "type", text: "a" }] as const)
    expect(await f.embedded.perform(action, signal)).toEqual({ status: "failed" });
  expect(await f.embedded.preview!(true)).toEqual({ status: "failed" });
  expect(f.perform).not.toHaveBeenCalled();
  expect(f.preview).not.toHaveBeenCalled();
  f.stops[0]!();
  const newer = f.connect();
  stop!();
  expect(f.disconnect).not.toHaveBeenCalled();
  expect(f.connect()).toBeNull();
  newer!();
  newer!();
  expect(f.disconnect).toHaveBeenCalledTimes(1);
  expect(f.end).toHaveBeenCalledTimes(2);
  f.embedded.activity!({ ...f.actor, stop: vi.fn() });
  expect(f.show).toHaveBeenCalledTimes(1);
});

it("#3348: sleeping the Mac ends local activity and resumes neither engine on wake", () => {
  const f = fixture();
  f.embedded.activity!(f.actor);
  f.owner.pause("display");
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.closed).toHaveBeenCalledTimes(1);
  expect(f.connect()).toBeNull();
  f.owner.resume();
  f.embedded.activity!(f.actor);
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.link).not.toHaveBeenCalled();
});

describe("#7297: a Mac that locks or sleeps is no Stop", () => {
  const shot = { action: "screenshot" } as const;

  it.each(["locked", "display"] as const)(
    "#7297: a bot is told that it is so (%s) by its next answer, also once the Mac is back",
    async (why) => {
      for (const back of [false, true]) {
        const f = fixture();
        f.embedded.activity!(f.actor);
        f.owner.pause(why);
        if (back) f.owner.resume();
        for (const action of [shot, { action: "check" }] as const)
          expect(await f.embedded.perform(action, signal)).toEqual({ status: why });
        expect(await f.embedded.preview!(true)).toEqual({ status: why });
        expect(f.perform).not.toHaveBeenCalled();
        expect(f.actor.stop).not.toHaveBeenCalled();
      }
    },
  );

  it("#7297: what is cut off says why, and how much of a text went in", async () => {
    const f = fixture();
    const cut = Promise.withResolvers<ComputerResult>();
    f.perform.mockReturnValueOnce(cut.promise as never);
    f.embedded.activity!(f.actor);
    const typing = f.embedded.perform({ action: "type", text: "one two" }, signal);
    f.owner.pause("locked");
    cut.resolve({ status: "failed", typed: { count: 3, unsure: true } });
    expect(await typing).toEqual({ status: "locked", typed: { count: 3, unsure: true } });
  });

  it("#7297: a bot that starts while the Mac is locked is told so, and starts once it is asked to look again", async () => {
    const f = fixture();
    f.owner.pause("locked");
    f.embedded.activity!(f.actor);
    expect(f.actor.stop).not.toHaveBeenCalled();
    expect(f.show).not.toHaveBeenCalled();
    expect(await f.embedded.perform(shot, signal)).toEqual({ status: "locked" });
    // The engine lets go of the Mac while its card waits. Unlocked, the person presses Check again.
    f.embedded.activity!(null);
    f.owner.resume();
    f.embedded.activity!({ ...f.actor, stop: vi.fn() });
    expect(await f.embedded.perform(shot, signal)).toEqual({ status: "ready" });
    expect(f.show).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Otto" }));
  });

  it("#7297: the same with somebody watching, who sees the Mac again once it is unlocked", async () => {
    const f = fixture();
    const watching: ComputerActivity = { kind: "watching", name: undefined, stop: f.actor.stop };
    f.embedded.activity!(f.actor);
    f.owner.pause("locked");
    expect(await f.embedded.perform(shot, signal)).toEqual({ status: "locked" });
    // The bot is done with it. Its watcher keeps the same session.
    f.embedded.activity!(watching);
    expect(await f.embedded.preview!(false)).toEqual({ status: "locked" });
    f.owner.resume();
    expect(await f.embedded.preview!(false)).toMatchObject({ status: "frame" });
    f.embedded.activity!(f.actor);
    expect(await f.embedded.perform(shot, signal)).toEqual({ status: "ready" });
    // Stop is still Stop.
    f.show.mock.lastCall![0]!.stop();
    expect(f.actor.stop).toHaveBeenCalledTimes(1);
  });

  it("#7297: closing the app still stops the bot", () => {
    const f = fixture();
    f.embedded.activity!(f.actor);
    f.owner.close();
    expect(f.actor.stop).toHaveBeenCalledTimes(1);
    const late = vi.fn();
    f.embedded.activity!({ ...f.actor, stop: late });
    expect(late).toHaveBeenCalledTimes(1);
    expect(f.connect()).toBeNull();
  });
});

it("#7297: over the engine's port a lock answers the call on its way, and Stop goes on being Stop", async () => {
  const f = fixture();
  const app = new EventEmitter();
  const utility = new EventEmitter();
  serveComputer(
    Object.assign(app, { postMessage: (data: unknown) => utility.emit("message", { data }) }),
    f.embedded,
  );
  const engine = computerOnPort(
    Object.assign(utility, { postMessage: (data: unknown) => app.emit("message", { data }) }),
    true,
  );
  const cut = Promise.withResolvers<ComputerResult>();
  f.perform.mockReturnValueOnce(cut.promise as never);
  engine.activity!(f.actor);
  const typing = engine.perform({ action: "type", text: "one two" }, signal);
  f.owner.pause("locked");
  cut.resolve({ status: "failed", typed: { count: 3 } });
  expect(await typing).toEqual({ status: "locked", typed: { count: 3 } });
  // Between two calls too.
  expect(await engine.perform({ action: "screenshot" }, signal)).toEqual({ status: "locked" });
  expect(f.actor.stop).not.toHaveBeenCalled();
  engine.activity!(null);
  f.owner.resume();
  const next: ComputerActivity = { ...f.actor, stop: vi.fn() };
  engine.activity!(next);
  f.show.mock.lastCall![0]!.stop();
  expect(next.stop).toHaveBeenCalledTimes(1);
});

it.each(["empty", "throw"])(
  "#3348: an %s connection leaves the Mac free for local work",
  (outcome) => {
    const f = fixture();
    f.link.mockImplementationOnce(() => {
      if (outcome === "throw") throw new Error("failed");
      return null;
    });
    if (outcome === "throw") expect(f.connect).toThrow();
    else expect(f.connect()).toBeNull();
    f.embedded.activity!(f.actor);
    expect(f.show).toHaveBeenCalledTimes(1);
  },
);
