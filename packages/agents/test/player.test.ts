import { describe, expect, it } from "vitest";
import {
  playRecording,
  type AgentTransport,
  type ProgramExit,
  type Recording,
  ReplayError,
} from "../src/index.ts";
import { loadRecording, RECORDINGS } from "./recordings.ts";

/**
 * Stands in for an adapter: sends each expected frame in turn, and before each one waits for the
 * inbound frames the recording delivers ahead of it. `change` alters what it sends.
 */
async function echo(
  recording: Recording,
  transport: AgentTransport,
  options: { change?: (frame: unknown, index: number) => unknown; stopBefore?: number } = {},
) {
  const inbox: unknown[] = [];
  const exits: ProgramExit[] = [];
  let wake = () => {};
  transport.onFrame((frame) => {
    inbox.push(frame);
    wake();
  });
  transport.onExit((exit) => {
    exits.push(exit);
    wake();
  });
  const received: unknown[] = [];
  const next = async <T>(from: T[]): Promise<T> => {
    while (from.length === 0) await new Promise<void>((resolve) => (wake = resolve));
    return from.shift()!;
  };
  for (const [index, entry] of recording.entries.entries()) {
    if (index === options.stopBefore) break;
    if (entry.type === "expect_outbound") {
      transport.send(options.change ? options.change(entry.frame, index) : entry.frame);
    } else if (entry.type === "emit_inbound") {
      received.push(await next(inbox));
      expect(received.at(-1)).toEqual(entry.frame);
    } else {
      expect(await next(exits)).toEqual(
        entry.error === undefined
          ? { status: entry.status }
          : { status: entry.status, error: entry.error },
      );
    }
  }
  return received;
}

/** A recording of the given entries, scenario "s". */
const parse = (entries: Recording["entries"]): Recording => ({
  provider: "p",
  protocol: "p",
  version: "1",
  scenario: "s",
  entries,
});

/** Lets every pending delivery run. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

const SIMPLE = "simple/codex_transcript.ndjson";

describe("the replay player", () => {
  it.each(RECORDINGS)("passes a faithful echo of %s", async (name) => {
    const recording = loadRecording(name);
    const player = playRecording(recording);
    const received = await echo(recording, player.transport);
    expect(received).toHaveLength(
      recording.entries.filter((e) => e.type === "emit_inbound").length,
    );
    player.finish();
  });

  it("fails on a wrong frame and shows both", async () => {
    const recording = loadRecording(SIMPLE);
    const player = playRecording(recording);
    const wrong = { id: 1, method: "initialize", params: {} };
    await expect(echo(recording, player.transport, { change: () => wrong })).rejects.toThrow(
      ReplayError,
    );
    expect(() => player.finish()).toThrow(/wrong frame at simple line 2 \(initialize\)/);
    expect(() => player.finish()).toThrow(`    sent: {"id":1,"method":"initialize","params":{}}`);
    expect(() => player.finish()).toThrow(
      /expected: \{"id":1,"method":"initialize","params":\{"capabilities"/,
    );
  });

  it("fails when an expected frame is never sent", async () => {
    const recording = loadRecording(SIMPLE);
    const last = recording.entries.findLastIndex((entry) => entry.type === "expect_outbound");
    const player = playRecording(recording);
    await echo(recording, player.transport, { stopBefore: last });
    expect(() => player.finish()).toThrow(`never sent the frame at simple line ${last + 2}`);
  });

  it("compares through the test's normaliser", async () => {
    const recording = loadRecording(SIMPLE);
    const withoutId = (frame: unknown) => {
      if (typeof frame !== "object" || frame === null) return frame;
      const { id: _id, ...rest } = frame as Record<string, unknown>;
      return rest;
    };
    const player = playRecording(recording, { normalize: withoutId });
    await echo(recording, player.transport, {
      change: (frame) => ({ ...(frame as object), id: "made-by-the-adapter" }),
    });
    player.finish();
  });

  it("holds at a label until released", async () => {
    const recording = loadRecording("turn_interrupt/codex_transcript.ndjson");
    const held = recording.entries.findIndex(
      (entry) => entry.type === "emit_inbound" && entry.label === "turn/started",
    );
    expect(held).toBeGreaterThan(0);
    const player = playRecording(recording, { holdAt: ["turn/started"] });
    const received: unknown[] = [];
    player.transport.onFrame((frame) => received.push(frame));
    const done = echo(recording, player.transport);
    await player.reached("turn/started");
    await settled();
    const before = recording.entries.slice(0, held).filter((e) => e.type === "emit_inbound");
    expect(received).toHaveLength(before.length);
    player.release("turn/started");
    await done;
    player.finish();
  });

  it("ignores afterMs unless given a clock", async () => {
    const header = { provider: "p", protocol: "p", version: "1", scenario: "s" };
    const recording: Recording = {
      ...header,
      entries: [{ type: "emit_inbound", frame: { n: 1 }, afterMs: 60_000 }],
    };
    const received: unknown[] = [];
    playRecording(recording).transport.onFrame((frame) => received.push(frame));
    await settled();
    expect(received).toEqual([{ n: 1 }]);

    const sleeps: number[] = [];
    let wakeClock = () => {};
    const clock = {
      sleep: (ms: number) => (sleeps.push(ms), new Promise<void>((r) => (wakeClock = r))),
    };
    const timed: unknown[] = [];
    playRecording(recording, { clock }).transport.onFrame((frame) => timed.push(frame));
    await settled();
    expect([sleeps, timed]).toEqual([[60_000], []]);
    wakeClock();
    await settled();
    expect(timed).toEqual([{ n: 1 }]);
  });

  it("fails an adapter that sends ahead of frames it has not received", () => {
    const recording = loadRecording(SIMPLE);
    const player = playRecording(recording);
    const sendAll = () => {
      for (const entry of recording.entries) {
        if (entry.type === "expect_outbound") player.transport.send(entry.frame);
      }
    };
    expect(sendAll).toThrow(/sent .* while simple line 3 \(initialize\) is still undelivered/);
    expect(() => player.finish()).toThrow(ReplayError);
  });

  it("fails through finish when a frame handler sends a wrong frame", async () => {
    const unhandled: unknown[] = [];
    const collect = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", collect);
    try {
      const player = playRecording(
        parse([
          { type: "expect_outbound", frame: { id: 1 } },
          { type: "emit_inbound", frame: { id: 1, result: {} } },
          { type: "expect_outbound", frame: { id: 2 } },
        ]),
      );
      player.transport.onFrame(() => player.transport.send({ id: 3 }));
      player.transport.send({ id: 1 });
      await settled();
      await settled();
      expect(() => player.finish()).toThrow(/wrong frame at s line 4/);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", collect);
    }
  });

  it("fails at the end while a frame or the exit is undelivered", async () => {
    const recording = parse([
      { type: "expect_outbound", frame: { id: 1 } },
      { type: "emit_inbound", label: "reply", frame: { id: 1, result: {} } },
    ]);
    const player = playRecording(recording);
    player.transport.send({ id: 1 });
    await settled();
    expect(() => player.finish()).toThrow("s line 3 (reply) was never delivered");

    const exiting = playRecording(parse([{ type: "runtime_exit", status: "error" }]));
    await settled();
    expect(() => exiting.finish()).toThrow("s line 2 was never delivered");
  });

  it("delivers the exit to an exit listener alone", async () => {
    const player = playRecording(parse([{ type: "runtime_exit", status: "success" }]));
    const exits: ProgramExit[] = [];
    player.transport.onExit((exit) => exits.push(exit));
    await settled();
    expect(exits).toEqual([{ status: "success" }]);
    player.finish();
  });

  it("refuses a hold it could never reach", () => {
    const recording = loadRecording(SIMPLE);
    expect(() => playRecording(recording, { holdAt: ["no-such-label"] })).toThrow(
      'cannot hold at "no-such-label" #1',
    );
    // "initialized" is only on a frame the adapter sends.
    expect(() => playRecording(recording, { holdAt: ["initialized"] })).toThrow(
      'cannot hold at "initialized" #1',
    );
    expect(() =>
      playRecording(recording, { holdAt: [{ label: "config/read", occurrence: 3 }] }),
    ).toThrow('cannot hold at "config/read" #3');
  });

  it("holds at a later occurrence of a repeated label", async () => {
    const recording = loadRecording(SIMPLE);
    const at = recording.entries.findLastIndex(
      (entry) => entry.type === "emit_inbound" && entry.label === "config/read",
    );
    const player = playRecording(recording, { holdAt: [{ label: "config/read", occurrence: 2 }] });
    const received: unknown[] = [];
    player.transport.onFrame((frame) => received.push(frame));
    const done = echo(recording, player.transport);
    await player.reached("config/read", 2);
    await settled();
    const before = recording.entries.slice(0, at).filter((e) => e.type === "emit_inbound");
    expect(received).toHaveLength(before.length);
    player.release("config/read", 2);
    await done;
    player.finish();
  });

  it("passes a hold released before the player gets there", async () => {
    const recording = loadRecording(SIMPLE);
    const player = playRecording(recording, { holdAt: ["thread/started"] });
    player.release("thread/started");
    await echo(recording, player.transport);
    await player.reached("thread/started");
    player.finish();
  });
});
