// The dropped-connection check's rule for Retry now (#644), and the port that counts the app's
// attempts to connect while the proxy is cut. The Simulator check only ever sees the rule pass, so
// its failing cases are proven here.

import { createServer, Socket, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { EngineProxy } from "../simulator/engine-proxy.ts";
import {
  attemptsNotice,
  closeWithin,
  countAttempts,
  retriedAtOnce,
  RETRY_AT_ONCE_MS,
} from "../simulator/harness.ts";

// The strip says the next attempt is 12 s or more away by SHOWN; the tap's steps end at TAPPED.
const SHOWN = 1_000_000;
const TAPPED = SHOWN + 3_000;

describe("retriedAtOnce", () => {
  it("#3707: recognises the engine client's first retry after half a second", () => {
    expect(retriedAtOnce([SHOWN + 2_000, SHOWN + 2_500], SHOWN, TAPPED)).toBe(true);
    expect(retriedAtOnce([SHOWN + 2_000, SHOWN + 3_100], SHOWN, TAPPED)).toBe(true);
  });

  it("passes when the backoff's own attempt came between the strip and the tap", () => {
    const tapped = SHOWN + 21_000;
    expect(retriedAtOnce([SHOWN + 8_000, SHOWN + 20_000, SHOWN + 21_100], SHOWN, tapped)).toBe(
      true,
    );
  });

  it("passes however long the runner took from the strip to the end of the tap's steps", () => {
    // The backoff's own attempts at 10 s and 40 s, the tap at 60 s, its steps ending at 70 s.
    const attempts = [10_000, 40_000, 60_200, 60_700, 61_700].map((ms) => SHOWN + ms);
    expect(retriedAtOnce(attempts, SHOWN, SHOWN + 70_000)).toBe(true);
  });

  it("passes the second attempt at the bound after the tap's steps exactly", () => {
    const attempts = [TAPPED + RETRY_AT_ONCE_MS - 1_100, TAPPED + RETRY_AT_ONCE_MS];
    expect(retriedAtOnce(attempts, SHOWN, TAPPED)).toBe(true);
  });

  it("fails when Retry now did nothing: the engine client keeps its long waits", () => {
    const attempts = [9_000, 39_000, 69_000, 99_000].map((ms) => SHOWN + ms);
    expect(retriedAtOnce(attempts, SHOWN, TAPPED)).toBe(false);
    expect(retriedAtOnce(attempts, SHOWN, SHOWN + 90_000)).toBe(false);
  });

  it("fails on the backoff's own first steps, before the strip showed 12 s", () => {
    const attempts = [-15_000, -14_000, -12_000, -8_000, 8_000].map((ms) => SHOWN + ms);
    expect(retriedAtOnce(attempts, SHOWN, TAPPED)).toBe(false);
  });

  it("fails two attempts 12 s apart", () => {
    expect(retriedAtOnce([SHOWN + 1_000, SHOWN + 13_000], SHOWN, SHOWN + 10_000)).toBe(false);
  });

  it("fails when Retry now's attempts come later than the bound after the tap's steps", () => {
    const attempts = [TAPPED + RETRY_AT_ONCE_MS - 1_000, TAPPED + RETRY_AT_ONCE_MS + 100];
    expect(retriedAtOnce(attempts, SHOWN, TAPPED)).toBe(false);
  });

  it("fails one attempt after the tap, which the backoff could have made on its own", () => {
    expect(retriedAtOnce([SHOWN + 2_000], SHOWN, TAPPED)).toBe(false);
    expect(retriedAtOnce([], SHOWN, TAPPED)).toBe(false);
  });
});

describe("attemptsNotice", () => {
  it("gives every attempt since counting began and the end of the tap's steps, from when the strip said 12 s", () => {
    expect(
      attemptsNotice([SHOWN - 15_000, SHOWN - 7_100, SHOWN, SHOWN + 2_000], SHOWN, TAPPED),
    ).toEqual({
      message:
        "Retry now: the app asked for a WebSocket at -15000 ms, -7100 ms, +0 ms, +2000 ms, from when the strip said 12 s or more; the tap's steps ended at +3000 ms",
      type: "notice",
    });
    expect(attemptsNotice([], SHOWN, TAPPED).message).toContain("at no time,");
  });
});

/** A connection to `port` that sends `parts` in turn, settling once the other side has closed it. */
async function send(port: number, ...parts: string[]): Promise<void> {
  const app = new Socket();
  const closed = new Promise<void>((resolve) => app.once("close", () => resolve()));
  app.on("error", () => {});
  await new Promise<void>((resolve) => app.connect(port, "127.0.0.1", resolve));
  for (const part of parts) {
    app.write(part);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await closed;
}

const UPGRADE = "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n";

describe("countAttempts", () => {
  const closes: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const close of closes.splice(0)) await close();
  });

  it("F-557: a close bounded in time leaves no timer once it is done", async () => {
    const timers = () => process.getActiveResourcesInfo().filter((each) => each === "Timeout");
    // Done at once, so nothing but the close runs in between: no other timer comes or goes.
    const before = timers().length;
    await closeWithin(Promise.resolve(), 60_000);
    expect(timers()).toHaveLength(before);
  });

  it("counts each request for a WebSocket and drops its connection, and drops others uncounted", async () => {
    const counted = await countAttempts(0);
    const { port } = counted;
    closes.push(counted.close);
    const before = Date.now();
    await send(port, UPGRADE);
    await send(port, "GET /avatar.png HTTP/1.1\r\nHost: x\r\n\r\n");
    // A header in two parts is counted once it is all in.
    await send(port, UPGRADE.slice(0, 30), UPGRADE.slice(30));
    expect(counted.attempts).toHaveLength(2);
    expect(counted.attempts[0]).toBeGreaterThanOrEqual(before);
    expect(counted.attempts[1]).toBeGreaterThanOrEqual(counted.attempts[0]!);
    expect(counted.attempts[1]).toBeLessThanOrEqual(Date.now());
  });

  it("passes nothing on to the engine", async () => {
    let reached = 0;
    const engine: Server = createServer((socket) => {
      reached += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
    closes.push(() => new Promise<void>((resolve) => engine.close(() => resolve())));
    const port = (engine.address() as { port: number }).port;
    const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "pair");
    await proxy.start();
    closes.push(() => proxy.cut());
    await proxy.cut();
    const counted = await countAttempts(proxy.port);
    closes.push(counted.close);

    await send(proxy.port, UPGRADE);
    expect(counted.attempts).toHaveLength(1);
    expect(reached).toBe(0);
    expect(proxy.upgrades).toHaveLength(0);
  });

  it("frees the port when closed, so the proxy is restored there", async () => {
    let reached = 0;
    const engine: Server = createServer((socket) => {
      reached += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
    closes.push(() => new Promise<void>((resolve) => engine.close(() => resolve())));
    const port = (engine.address() as { port: number }).port;
    const proxy = new EngineProxy(`ws://127.0.0.1:${port}/ws`, "pair");
    await proxy.start();
    closes.push(() => proxy.cut());
    await proxy.cut();
    const counted = await countAttempts(proxy.port);
    await counted.close();

    await proxy.restore();
    const app = new Socket();
    app.on("error", () => {});
    await new Promise<void>((resolve) => app.connect(proxy.port, "127.0.0.1", resolve));
    await expect.poll(() => reached, { timeout: 5_000 }).toBe(1);
    app.destroy();
  });
});
