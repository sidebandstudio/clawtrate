import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import type { VoiceEvent } from "@clawtrate/core";
import { macVoice, type StartVoice } from "../src/main/call-voice.ts";

class Reader extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn();

  reply(line: string) {
    this.stdout.write(line + "\n");
  }
}

const available = '{"available":true}';
const settings = { voice: null, pace: 1 };
const reply = "  One 😀 two";
const events = () => vi.fn<(event: VoiceEvent) => void>();

async function source() {
  const readers: Reader[] = [];
  const start: StartVoice = (mode) => {
    const child = new Reader();
    if (mode === "--voice") {
      queueMicrotask(() => {
        child.reply(available);
        child.emit("close", 0);
      });
    } else readers.push(child);
    return child;
  };
  const controller = new AbortController();
  const voice = await macVoice(start, controller.signal);
  expect(voice).not.toBeNull();
  return { voice: voice!, readers, controller };
}

afterEach(() => {
  vi.useRealTimers();
});

it("#3655: a missing, failed, noisy or aborted voice probe never enables playback", async () => {
  for (const [bytes, status] of [
    ["", 0],
    [available + "\n", 1],
    [available, 0],
    [available + "\n?", 0],
    [available + "\n" + available + "\n", 0],
    ['{"available":false}\n', 0],
    ['{"available":true,"more":true}\n', 0],
    ["x".repeat(65), 0],
  ] as const) {
    const reader = new Reader();
    const promise = macVoice(() => reader, new AbortController().signal);
    reader.stdout.write(bytes);
    reader.emit("close", status);
    expect(await promise).toBeNull();
  }
  const controller = new AbortController();
  const start = vi.fn(() => new Reader());
  const opening = macVoice(start, controller.signal);
  controller.abort();
  expect(await opening).toBeNull();
  expect(await macVoice(start, controller.signal)).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.results[0]!.value.kill).toHaveBeenCalledOnce();
  const cancelling = new AbortController();
  const openingReader = new Reader();
  const cancelled = await macVoice(() => {
    cancelling.abort();
    return openingReader;
  }, cancelling.signal);
  expect(cancelled).toBeNull();
  expect(openingReader.kill).toHaveBeenCalledOnce();
});

it("#3655: a reply travels only on the pipe and a completed reading stops at its full length", async () => {
  const { voice, readers } = await source();
  const report = events();
  const playback = voice.speak(reply, settings, report);
  const reader = readers[0]!;
  expect(reader.stdin.read().toString()).toBe(JSON.stringify({ text: reply, ...settings }) + "\n");
  reader.stdout.write('{"spo');
  reader.stdout.write('ken":5}\n{"spoken":8}\n{"done":true}\n');
  reader.emit("close", 0);
  expect(report.mock.calls).toEqual([
    [{ kind: "spoken", upTo: 5 }],
    [{ kind: "spoken", upTo: 8 }],
    [{ kind: "done" }],
  ]);
  expect(playback.stop()).toBe(reply.length);
});

it("#3655: interrupting a reply keeps the last completed word and ignores even a late finish", async () => {
  const { voice, readers, controller } = await source();
  const report = events();
  const first = voice.speak(reply, settings, report);
  const reader = readers[0]!;
  reader.reply('{"spoken":5}');
  const next = voice.speak("Other words", settings, report);
  expect(reader.stdin.destroyed).toBe(true);
  reader.reply('{"done":true}');
  reader.emit("close", 0);
  expect(first.stop()).toBe(5);
  expect(first.stop()).toBe(5);
  expect(readers[1]!.stdin.destroyed).toBe(false);
  controller.abort();
  expect(next.stop()).toBe(0);
  expect(readers[1]!.stdin.destroyed).toBe(true);
  readers[1]!.reply('{"spoken":4}');
  readers[1]!.emit("error", new Error("late"));
  readers[1]!.emit("close", null);
  expect(report).toHaveBeenCalledExactlyOnceWith({ kind: "spoken", upTo: 5 });
});

it("#3655: playback refuses invalid or backward cuts, including the middle of an emoji", async () => {
  const { voice, readers } = await source();
  for (const bad of [4, 5, 5.5, 7, -1, reply.length, reply.length + 1, "8"]) {
    const report = events();
    const playback = voice.speak(reply, settings, report);
    const child = readers.at(-1)!;
    child.reply('{"spoken":5}');
    child.reply(JSON.stringify({ spoken: bad }));
    child.reply('{"done":true}');
    child.emit("close", 0);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith({ kind: "failed", message: "The Mac voice stopped." });
    expect(playback.stop()).toBe(5);
  }
});

it("#3655: invalid reply text and pace never start a voice or echo private text in errors", async () => {
  const { voice, readers } = await source();
  for (const text of ["\ud800", "a\0b", "z".repeat(64_001)]) {
    const report = events();
    expect(voice.speak(text, settings, report).stop()).toBe(0);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      kind: "failed",
      message: "The Mac voice stopped.",
    });
  }
  for (const pace of [0.49, 2.01, Number.NaN]) voice.speak(reply, { ...settings, pace }, events());
  expect(readers).toHaveLength(0);
  const report = events();
  voice.speak(reply, settings, report);
  readers[0]!.reply('{"failed":"private words"}');
  readers[0]!.emit("close", 0);
  expect(report).toHaveBeenCalledExactlyOnceWith({
    kind: "failed",
    message: "The Mac voice stopped.",
  });
});

it("#3655: a stuck voice is stopped even when its input closes without a response", async () => {
  const { voice, readers } = await source();
  vi.useFakeTimers();
  const report = events();
  voice.speak(reply, settings, report);
  vi.advanceTimersByTime(65_000);
  expect(readers[0]!.stdin.destroyed).toBe(true);
  expect(report).toHaveBeenCalledOnce();
  expect(readers[0]!.kill).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(readers[0]!.kill).toHaveBeenCalledOnce();
  readers[0]!.emit("close", 0);
  expect(report).toHaveBeenCalledOnce();
});

it("#4658: the voices to choose from are read anew each time, whole, and only names a reading takes", async () => {
  const lists: Reader[] = [];
  const voice = (await macVoice((mode) => {
    const child = new Reader();
    if (mode === "--voice")
      queueMicrotask(() => {
        child.reply(available);
        child.emit("close", 0);
      });
    else {
      expect(mode).toBe("--voices");
      lists.push(child);
    }
    return child;
  }, new AbortController().signal))!;
  const list = async (bytes: Buffer, status = 0) => {
    const names = voice.voices();
    const child = lists.at(-1)!;
    // A letter of two bytes can be cut between two reads.
    child.stdout.write(bytes.subarray(0, 15));
    child.stdout.write(bytes.subarray(15));
    child.emit("close", status);
    return names;
  };
  const line = (voices: unknown) => Buffer.from(JSON.stringify({ voices }) + "\n");
  expect(await list(line(["Amélie", "Tom"]))).toEqual(["Amélie", "Tom"]);
  expect(await list(line(["Zoe", "", " ", 4, "a\nb", "x".repeat(101)]))).toEqual(["Zoe"]);
  expect(lists).toHaveLength(2);
  await expect(list(line(["Tom"]), 1)).rejects.toThrow("The voices couldn’t be read.");
  await expect(list(line("Tom"))).rejects.toThrow("The voices couldn’t be read.");
  await expect(list(Buffer.from("?"))).rejects.toThrow("The voices couldn’t be read.");
  await expect(list(line(["x".repeat(40_000)]))).rejects.toThrow("The voices couldn’t be read.");
});
