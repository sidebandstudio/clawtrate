import { afterEach, describe, expect, it, vi } from "vitest";
import { openSwitcherProbe } from "../src/switcher-probe.ts";

/** A socket that records what was opened and what it sent, and closes when told to. */
class FakeSocket {
  static opened: FakeSocket[] = [];
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly url: string;
  readonly sent: string[] = [];
  constructor(url: string) {
    this.url = url;
    FakeSocket.opened.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.onclose?.();
  }
}

afterEach(() => {
  FakeSocket.opened = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the Simulator check's switcher probe", () => {
  it("opens another socket when one closes, and none once it is closed for good", () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
    const stop = openSwitcherProbe(4321);
    expect(FakeSocket.opened.map((s) => s.url)).toEqual(["ws://127.0.0.1:4321"]);

    // The socket closes while the app is away from the front.
    FakeSocket.opened[0]!.onclose?.();
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.opened).toHaveLength(2);

    stop();
    vi.advanceTimersByTime(10_000);
    expect(FakeSocket.opened).toHaveLength(2);
  });

  it("blocks for as long as the check asks, 10 minutes at most, says when it began and ends, then that it resumed", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    // A clock that moves a second each time it is read, so the block's loop ends at once.
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1_000));
    const stop = openSwitcherProbe(4321);
    const socket = FakeSocket.opened[0]!;
    const block = (data: unknown) => {
      socket.sent.length = 0;
      const before = now;
      socket.onmessage?.({ data });
      return { sent: [...socket.sent], startedAt: before + 1_000 };
    };

    const asked = block("block 240000");
    expect(asked.sent).toEqual([
      JSON.stringify({ startedAt: asked.startedAt, unblockAt: asked.startedAt + 240_000 }),
      "resumed",
    ]);
    expect(now).toBeGreaterThanOrEqual(asked.startedAt + 240_000);

    const tooLong = block("block 3600000");
    expect(tooLong.sent).toEqual([
      JSON.stringify({ startedAt: tooLong.startedAt, unblockAt: tooLong.startedAt + 600_000 }),
      "resumed",
    ]);

    // Anything else blocks nothing.
    for (const data of ["block", "resumed", "block -1", "block 1.5", " block 5", 240_000]) {
      expect(block(data).sent).toEqual([]);
    }
    stop();
  });
});
