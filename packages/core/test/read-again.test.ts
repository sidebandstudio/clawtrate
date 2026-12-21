// #592: a read made right after a hello that the gateway may answer if asked again is asked
// again by the client, a few times further apart and then once more on the gateway's next event;
// a refusal is not, and a try never outlives its connection.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  answerKind,
  askedAgainWhenSuperseded,
  SUPERSEDED_TRIES,
  SUPERSEDED_WAIT_MS,
  READ_AGAIN_MAX_MS,
  READ_AGAIN_MS,
  READ_AGAIN_TRIES,
  readAgain,
} from "../src/read-again.ts";
import { until } from "./fake-gateway.ts";

/**
 * The gateway's exact answer to `sessions.subscribe` while it starts: an error its handler
 * threw, sent as `UNAVAILABLE` with no flag and no reason (OpenClaw 2026.10.6 and 2026.11.10).
 */
const REGISTRY_CHANGING = {
  code: "UNAVAILABLE",
  message:
    "AgentDatabaseRegistryChangedError: Agent database registry ownership is changing during discovery",
};
/** A read the gateway marks as passing: a request that came while it was still starting. */
const STARTING = {
  code: "UNAVAILABLE",
  message: "sessions.subscribe unavailable during gateway startup",
  retryable: true,
  retryAfterMs: 1,
  details: { reason: "startup-sidecars", method: "sessions.subscribe" },
};
/** 2026.11.10's full disk: marked retryable, but it lasts until someone frees space. */
const DISK_FULL = {
  code: "UNAVAILABLE",
  message:
    "OpenClaw couldn't save your conversation because the disk is full. Free up space on the computer running OpenClaw before continuing.",
  retryable: true,
  details: { code: "SQLITE_FULL" },
};

type Shape = { code: string; message: string; retryable?: boolean; details?: unknown };

describe("answerKind: what the gateway says of its answer (2026.10.6 and 2026.11.10)", () => {
  const answer = (shape: {
    code: string;
    message?: string;
    retryable?: boolean;
    retryAfterMs?: number;
    details?: unknown;
  }) => new GatewayProtocolRequestError({ message: "x", ...shape });

  it("passing: marked retryable, or a named reason that passes", () => {
    for (const shape of [
      STARTING,
      // A request that took too long to start (both versions' dispatch).
      { code: "UNAVAILABLE", retryable: true, details: { reason: "request-start-timeout" } },
      { code: "UNAVAILABLE", message: "gateway closing before request dispatch", retryable: true },
      { code: "UNAVAILABLE", message: "The server is busy.", retryable: true },
      // 2026.10.6: an agent database still being inspected.
      {
        code: "UNAVAILABLE",
        retryable: true,
        retryAfterMs: 250,
        details: { code: "agent-database-inspection-pending", agentId: "main" },
      },
      // 2026.11.10: operator access refreshing, and the database connection lost.
      {
        code: "UNAVAILABLE",
        retryable: true,
        details: { code: "OPERATOR_ACCESS_UNAVAILABLE" },
      },
      { code: "UNAVAILABLE", details: { code: "unavailable" } },
      // Busy or locked storage, when it comes named.
      { code: "UNAVAILABLE", details: { code: "SQLITE_BUSY" } },
      { code: "UNAVAILABLE", details: { code: "SQLITE_LOCKED" } },
    ])
      expect(answerKind(answer(shape)), JSON.stringify(shape)).toBe("passing");
  });

  it("unclassified: an error a handler threw, with no flag and no reason", () => {
    expect(answerKind(answer(REGISTRY_CHANGING))).toBe("unclassified");
    // 2026.11.10 sends busy storage this way too.
    expect(answerKind(answer({ code: "UNAVAILABLE", message: "database is locked" }))).toBe(
      "unclassified",
    );
  });

  it("lasting: refusals, named lasting reasons, a full disk, and no answer at all", () => {
    for (const shape of [
      DISK_FULL,
      { code: "FORBIDDEN", details: { code: "MISSING_SCOPE" } },
      { code: "INVALID_REQUEST" },
      { code: "NOT_FOUND" },
      { code: "UNAVAILABLE", details: { code: "INCOGNITO_SESSION_ENDED" } },
      { code: "UNAVAILABLE", details: { code: "STALE_INSTALL" } },
      {
        code: "UNAVAILABLE",
        details: { code: "agent-database-inspection-failed", agentId: "main" },
      },
      { code: "UNAVAILABLE", details: { code: "SQLITE_IOERR" } },
      { code: "UNAVAILABLE", details: { code: "SQLITE_READONLY" } },
      { code: "UNAVAILABLE", details: { code: "storage-worker-memory" } },
      { code: "UNAVAILABLE", details: { code: "session_actor_reconciliation" } },
      { code: "UNAVAILABLE", details: { reason: "STATE_OWNER_CHANGED" } },
    ])
      expect(answerKind(answer(shape)), JSON.stringify(shape)).toBe("lasting");
    expect(answerKind(new Error("socket closed"))).toBe("lasting");
  });
});

describe("readAgain's bound", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const unclassified = new GatewayProtocolRequestError({ code: "UNAVAILABLE", message: "busy" });

  /** When each read was made, in fake milliseconds, until `readAgain` gives up. */
  async function times(error: unknown, options: { firstMs?: number } = {}): Promise<number[]> {
    vi.useFakeTimers();
    const start = Date.now();
    const at: number[] = [];
    const read = readAgain(
      () => {
        at.push(Date.now() - start);
        return Promise.reject(error);
      },
      () => true,
      options,
    );
    const settled = read.catch((caught: unknown) => caught);
    await vi.runAllTimersAsync();
    expect(await settled).toBe(error);
    return at;
  }

  it("is four more tries, waiting 1, 2, 4 and 8 seconds", async () => {
    expect([READ_AGAIN_TRIES, READ_AGAIN_MS, READ_AGAIN_MAX_MS]).toEqual([4, 1_000, 8_000]);
    expect(await times(unclassified)).toEqual([0, 1_000, 3_000, 7_000, 15_000]);
  });

  it("waits as long as the gateway asks, but never past 8 seconds", async () => {
    const later = new GatewayProtocolRequestError({
      code: "UNAVAILABLE",
      message: "busy",
      retryable: true,
      retryAfterMs: 5_000,
    });
    expect(await times(later)).toEqual([0, 5_000, 10_000, 15_000, 23_000]);
    const much = new GatewayProtocolRequestError({
      code: "UNAVAILABLE",
      message: "busy",
      retryable: true,
      retryAfterMs: 60_000,
    });
    expect(await times(much)).toEqual([0, 8_000, 16_000, 24_000, 32_000]);
  });

  it("makes no try, and doesn't wait, once its connection is gone", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const read = readAgain(
      () => {
        tries += 1;
        return Promise.reject(unclassified);
      },
      () => false,
    ).catch((caught: unknown) => caught);
    // No timer runs: it gives up at once.
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([read, Promise.resolve("still waiting")])).toBe(unclassified);
    expect(tries).toBe(1);
  });

  it("stops waiting when its connection ends", async () => {
    vi.useFakeTimers();
    let current = true;
    const ended = new AbortController();
    let tries = 0;
    const read = readAgain(
      () => {
        tries += 1;
        return Promise.reject(unclassified);
      },
      () => current,
      { ended: ended.signal },
    ).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(10);
    current = false;
    ended.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([read, Promise.resolve("still waiting")])).toBe(unclassified);
    expect(tries).toBe(1);
  });

  it("leaves no listener on its connection once a wait is over, so nothing builds up", async () => {
    vi.useFakeTimers();
    // A connection's end, counting the waits listening to it.
    let listening = 0;
    let most = 0;
    const ended = {
      aborted: false,
      addEventListener: () => {
        listening += 1;
        most = Math.max(most, listening);
      },
      removeEventListener: () => {
        listening -= 1;
      },
    } as unknown as AbortSignal;
    for (let read = 0; read < 3; read += 1) {
      const settled = readAgain(
        () => Promise.reject(unclassified),
        () => true,
        {
          ended,
          firstMs: 10,
        },
      ).catch(() => {});
      await vi.runAllTimersAsync();
      await settled;
    }
    // Four waits each for three reads, one at a time, and none left listening.
    expect(most).toBe(1);
    expect(listening).toBe(0);
  });
});

describe("#1631: a read OpenClaw refuses as superseded is asked again, a few times, and only that", () => {
  /** OpenClaw 2026.12.1's refusal while its worker rebuilds the model catalogue. */
  const CATALOG = {
    code: "UNAVAILABLE",
    message:
      "Error: prepared model runtime catalog generation was superseded for /s/agents/main/agent",
  };
  /** 2026.11's refusal that lasts minutes after a sign-in (#1008): not asked again. */
  const PUBLICATION = {
    code: "UNAVAILABLE",
    message: "Error: prepared model runtime publication was superseded for /s/agents/pip/agent",
  };
  /** Refused by `shape` the first `refusals` times, then answered; counts its calls. */
  const refusedThen = (shape: Shape | Error, refusals: number) => {
    let calls = 0;
    const read = async () => {
      calls += 1;
      if (calls <= refusals)
        throw shape instanceof Error ? shape : new GatewayProtocolRequestError(shape);
      return "answer";
    };
    return { read, calls: () => calls };
  };

  it("refused once as superseded, it is read again and answered", async () => {
    const { read, calls } = refusedThen(CATALOG, 1);
    await expect(askedAgainWhenSuperseded(read, () => true, { waitMs: 1 })).resolves.toBe("answer");
    expect(calls()).toBe(2);
  });

  it(`it is asked ${SUPERSEDED_TRIES} more times, ${SUPERSEDED_WAIT_MS} ms apart, then the refusal is thrown`, async () => {
    expect([SUPERSEDED_TRIES, SUPERSEDED_WAIT_MS]).toEqual([3, 500]);
    const { read, calls } = refusedThen(CATALOG, 99);
    await expect(askedAgainWhenSuperseded(read, () => true, { waitMs: 1 })).rejects.toThrow(
      /catalog generation was superseded/,
    );
    expect(calls()).toBe(1 + SUPERSEDED_TRIES);
    // Refused exactly as often as it may be asked, it is answered on the last try.
    const last = refusedThen(CATALOG, SUPERSEDED_TRIES);
    await expect(askedAgainWhenSuperseded(last.read, () => true, { waitMs: 1 })).resolves.toBe(
      "answer",
    );
  });

  it("any other refusal passes straight through, after one read", async () => {
    for (const other of [
      { code: "UNAVAILABLE", message: "status unavailable" },
      PUBLICATION,
      REGISTRY_CHANGING,
      STARTING,
      { ...CATALOG, code: "INVALID_REQUEST" },
      new Error(CATALOG.message),
    ]) {
      const { read, calls } = refusedThen(other, 1);
      await expect(askedAgainWhenSuperseded(read, () => true, { waitMs: 1 })).rejects.toThrow();
      expect(calls()).toBe(1);
    }
  });

  it("no try is made once its connection has gone", async () => {
    let current = true;
    const { read, calls } = refusedThen(CATALOG, 99);
    const asking = askedAgainWhenSuperseded(
      async () => {
        current = false;
        return read();
      },
      () => current,
      { waitMs: 1 },
    );
    await expect(asking).rejects.toThrow(/superseded/);
    expect(calls()).toBe(1);
    const ended = new AbortController();
    const waiting = refusedThen(CATALOG, 99);
    const out = askedAgainWhenSuperseded(waiting.read, () => true, {
      waitMs: 60_000,
      ended: ended.signal,
    });
    await until(() => waiting.calls() === 1);
    ended.abort();
    await expect(out).rejects.toThrow(/superseded/);
    expect(waiting.calls()).toBe(1);
  });
});
