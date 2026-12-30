import { EventEmitter } from "node:events";
import type {
  ComputerActivity,
  ComputerHost,
  ComputerPreview,
  ComputerResult,
} from "@clawtrate/engine";
import { windowlessComputer } from "@clawtrate/engine/mac";
import { expect, it, vi } from "vitest";
import {
  computerOnPort,
  serveComputer,
  type ComputerReply,
  type ComputerRequest,
} from "../src/engine/computer.ts";

// Deliver the two directions independently. Stop can cross a late picture or a pending key.
function connection() {
  const requests: ComputerRequest[] = [];
  const replies: ComputerReply[] = [];
  const app = Object.assign(new EventEmitter(), {
    postMessage: (m: ComputerReply) => replies.push(m),
  });
  const utility = Object.assign(new EventEmitter(), {
    postMessage: (m: ComputerRequest) => requests.push(m),
  });
  const show = vi.fn<(actor: ComputerActivity | null) => void>();
  const close = vi.fn();
  const perform = vi.fn<ComputerHost["perform"]>(async () => ({ status: "ready" }));
  const preview = vi.fn(async (_full: boolean): Promise<ComputerPreview> => ({
    status: "frame",
    jpeg: "picture",
  }));
  const host = windowlessComputer(() => ({ close, perform, preview }), show);
  const end = serveComputer(app, host);
  const engine = computerOnPort(utility, true);
  const send = (data: ComputerRequest) => app.emit("message", { data });
  const receive = (data: ComputerReply) => utility.emit("message", { data });
  const flush = async () => {
    for (const data of requests.splice(0)) send(data);
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const data of replies.splice(0)) receive(data);
  };
  const stop = vi.fn();
  const bot: ComputerActivity = { kind: "bot", name: "Bo", stop };
  return {
    engine,
    requests,
    replies,
    show,
    close,
    perform,
    preview,
    end,
    send,
    receive,
    flush,
    stop,
    bot,
  };
}
const signal = new AbortController().signal;
const type = { action: "type", text: "test" } as const;

it("#3348: only a status check can run on the private app port before a session", async () => {
  const f = connection();
  const state = f.engine.perform({ action: "check" }, signal);
  await f.flush();
  expect(await state).toEqual({ status: "ready" });
  expect(await f.engine.perform(type, signal)).toEqual({ status: "failed" });
  expect(await f.engine.preview!(true)).toEqual({ status: "failed" });
  f.send({ type: "computer", id: 3, action: type });
  f.send({ type: "computer-preview", id: 2, full: true });
  expect(f.perform).toHaveBeenCalledTimes(1);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.show).not.toHaveBeenCalled();
  f.end();
});

it("#3348: the desktop keeps one Stop across bot, watcher and controller changes", async () => {
  const f = connection();
  f.engine.activity!(f.bot);
  await f.flush();
  const first = f.show.mock.calls[0]![0]!;
  expect(first).toMatchObject({ kind: "bot", name: "Bo" });
  f.engine.activity!({ kind: "watching", name: undefined, stop: f.stop });
  f.engine.activity!({ kind: "controlling", name: "Studio", stop: f.stop });
  const view = f.engine.preview!(true);
  await f.flush();
  expect(await view).toMatchObject({ status: "frame" });
  expect(f.show.mock.calls[1]![0]).toEqual({ kind: "watching", name: undefined, stop: first.stop });
  expect(f.show.mock.calls[2]![0]).toEqual({
    kind: "controlling",
    name: "Studio",
    stop: first.stop,
  });
  expect(f.close).not.toHaveBeenCalled();
  first.stop();
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.stop).not.toHaveBeenCalled();
  await f.flush();
  expect(f.stop).toHaveBeenCalledOnce();
  f.end();
});

it("#3348: immediate Stop at the Mac drops a queued local action and cannot reopen on replay", async () => {
  const f = connection();
  f.show.mockImplementationOnce((shown) => shown!.stop());
  f.engine.activity!(f.bot);
  const input = f.engine.perform(type, signal);
  const old = [...f.requests];
  await f.flush();
  expect(f.stop).toHaveBeenCalledOnce();
  expect(await input).toEqual({ status: "failed" });
  expect(f.perform).not.toHaveBeenCalled();
  f.engine.activity!(f.bot);
  for (const request of old) f.send(request);
  await f.flush();
  expect(f.perform).not.toHaveBeenCalled();
  expect(f.show).toHaveBeenCalledTimes(2);
  f.end();
});

it("#3348: late pictures, input and Stop from one embedded session cannot affect the next", async () => {
  const f = connection();
  const result = Promise.withResolvers<ComputerResult>();
  const frame = Promise.withResolvers<ComputerPreview>();
  f.preview.mockImplementationOnce(() => frame.promise);
  f.perform.mockImplementationOnce(() => result.promise);
  f.engine.activity!(f.bot);
  const oldInput = f.engine.perform(type, signal);
  const oldFrame = f.engine.preview!(true);
  const old = [...f.requests];
  await f.flush();
  const stop = f.show.mock.calls[0]![0]!.stop;
  stop();
  const stopped = f.replies[0]!;
  expect(f.perform.mock.calls[0]![1].aborted).toBe(true);
  await f.flush();
  expect(await oldInput).toEqual({ status: "failed" });
  expect(await oldFrame).toEqual({ status: "failed" });
  const next = vi.fn();
  f.engine.activity!({ ...f.bot, stop: next });
  await f.flush();
  result.resolve({ status: "confirmed" });
  frame.resolve({ status: "frame", jpeg: "late" });
  for (const request of old) f.send(request);
  f.receive(stopped);
  stop();
  await f.flush();
  expect(f.perform).toHaveBeenCalledTimes(1);
  expect(f.preview).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
  expect(f.show.mock.calls.at(-1)![0]?.name).toBe("Bo");
  const fresh = f.engine.perform(type, signal);
  await f.flush();
  expect(await fresh).toEqual({ status: "ready" });
  f.engine.activity!(null);
  await f.flush();
  expect(f.show).toHaveBeenLastCalledWith(null);
  f.end();
});

it("#3348: ending the utility process clears its menu and refuses both late and repeated work", async () => {
  const f = connection();
  f.engine.activity!(f.bot);
  const old = [...f.requests];
  await f.flush();
  const stop = f.show.mock.calls[0]![0]!.stop;
  f.end();
  f.end();
  stop();
  for (const request of old) f.send(request);
  expect(f.show).toHaveBeenLastCalledWith(null);
  expect(f.show).toHaveBeenCalledTimes(2);
  expect(f.replies).toEqual([]);
});

it("#6835: input that Take control ends stops at the app in the middle of a text, and the same session goes on", async () => {
  const f = connection();
  const typed: string[] = [];
  f.perform.mockImplementationOnce(async (_, stop) => {
    for (const piece of ["one", "two", "three"]) {
      if (stop.aborted) return { status: "failed" };
      typed.push(piece);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { status: "sent" };
  });
  f.engine.activity!(f.bot);
  const taken = new AbortController();
  const input = f.engine.perform(type, taken.signal);
  for (const data of f.requests.splice(0)) f.send(data);
  expect(typed).toEqual(["one"]);
  taken.abort();
  expect(await input).toEqual({ status: "failed" });
  await f.flush();
  await f.flush();
  expect(typed).toEqual(["one"]);
  // The menu keeps the bot, and what it does next goes through.
  expect(f.show).toHaveBeenCalledOnce();
  expect(f.stop).not.toHaveBeenCalled();
  const next = f.engine.perform(type, signal);
  await f.flush();
  expect(await next).toEqual({ status: "ready" });
  f.end();
});
