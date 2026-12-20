import { PassThrough } from "node:stream";
import type { ComputerActivity } from "@clawtrate/engine";
import { expect, it, vi } from "vitest";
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
  f.owner.pause();
  expect(f.actor.stop).toHaveBeenCalledTimes(1);
  expect(f.connect()).toBeNull();
  const late = vi.fn();
  f.embedded.activity!({ ...f.actor, stop: late });
  expect(late).toHaveBeenCalledTimes(1);
  f.owner.resume();
  f.embedded.activity!(f.actor);
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.link).not.toHaveBeenCalled();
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
