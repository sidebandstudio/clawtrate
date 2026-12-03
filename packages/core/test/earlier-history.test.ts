// A history page that begins inside a run is read on until the run's start is in (#1670). The
// pages are the forms both OpenClaw versions answer, as measured on development gateways:
// 2026.11.10 gives a latest-rows page an `olderCursor` and a page read by it no `hasMore`;
// 2026.10.6 gives no cursor, only `hasMore` and `nextOffset`, and answers `offset` with the rows
// before. Invented content only.

import { afterEach, describe, expect, it } from "vitest";
import {
  earlierSelector,
  findHistoryItem,
  fitsTranscript,
  joinEarlier,
  MAX_EARLIER_PAGES,
  runCutAtStart,
} from "../src/earlier-history.ts";
import { MAX_HISTORY_BLOCKS } from "../src/state-bounds.ts";
import { mapHistory } from "../src/mapping.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

type Row = Record<string, unknown>;

const T0 = Date.UTC(2026, 10, 30, 9, 0);
let clock = 0;
const at = () => T0 + (clock += 1000);

const person = (id: string, text: string, runId: string): Row => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: at(),
  __openclaw: { id, idempotencyKey: `${runId}:user` },
});
const call = (runId: string, n: number): Row[] => [
  {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: `${runId}-call-${n}`,
        name: "read",
        arguments: { path: `notes/trail-${n}.md` },
      },
    ],
    timestamp: at(),
    stopReason: "toolUse",
    __openclaw: { id: `${runId}-a${n}`, runId },
  },
  {
    role: "toolResult",
    toolCallId: `${runId}-call-${n}`,
    toolName: "read",
    content: [{ type: "text", text: `Trail ${n}: four miles, shaded.` }],
    timestamp: at(),
    __openclaw: { id: `${runId}-r${n}`, runId },
  },
];
const reply = (runId: string, text: string): Row => ({
  role: "assistant",
  content: [{ type: "text", text }],
  timestamp: at(),
  stopReason: "stop",
  __openclaw: { id: `${runId}-end`, runId },
});
const run = (runId: string, calls: number, text: string) => [
  ...Array.from({ length: calls }, (_, n) => call(runId, n)).flat(),
  reply(runId, text),
];

/** A task: the person's message, a run of 40 actions, a second message and a run of 5. */
function task(): Row[] {
  clock = 0;
  return [
    person("m1", "Please tidy the trail notes.", "run-a"),
    ...run("run-a", 40, "The trail notes are tidy."),
    person("m2", "Now list the shaded ones.", "run-b"),
    ...run("run-b", 5, "Five trails are shaded."),
  ];
}

const texts = (client: ClawtrateClient) =>
  client.state.transcripts[KEY]!.items.map((item) =>
    item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
  );

type Opened = Awaited<ReturnType<typeof openTask>>;
let opened: Opened | null = null;
afterEach(async () => {
  await opened?.client.stop();
  opened = null;
});

/** A gateway whose task history is `rows`, answered by `answer` for each request. */
function historyGateway(answer: (params: Row) => unknown) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = (params) => answer(params as Row);
  return gateway;
}

describe("the rows a page begins in (#1670)", () => {
  it("a page whose first row is a run's, not a person's message, begins inside that run", () => {
    const rows = task();
    expect(runCutAtStart(rows.slice(20))).toBe("run-a");
    expect(runCutAtStart(rows)).toBeNull();
    expect(runCutAtStart([{ role: "assistant", content: [] }])).toBeNull();
    expect(
      runCutAtStart([{ role: "assistant", content: [], openclawAbort: { runId: "run-c" } }]),
    ).toBe("run-c");
    expect(runCutAtStart([])).toBeNull();
  });

  it("asks for the rows before a page by its cursor, else by its offset, else not at all", () => {
    expect(earlierSelector({ olderCursor: "older-1", hasMore: true, nextOffset: 9 })).toEqual({
      cursor: "older-1",
    });
    expect(earlierSelector({ hasMore: true, nextOffset: 186 })).toEqual({ offset: 186 });
    expect(earlierSelector({ hasMore: false, nextOffset: 186 })).toBeNull();
    expect(earlierSelector({ hasMore: true })).toBeNull();
    expect(earlierSelector({ hasMore: true, nextOffset: 0 })).toBeNull();
    expect(earlierSelector({})).toBeNull();
  });

  it("joins an earlier page before a later one, each row once, with the earlier page's word on what is before it", () => {
    const rows = task();
    const later = {
      messages: rows.slice(20),
      hasMore: true,
      nextOffset: 20,
      olderCursor: "c1",
      totalMessages: 100,
    };
    // The earlier page overlaps by one row: it is taken once.
    const earlier = { messages: rows.slice(5, 21), olderCursor: "c0" };
    const joined = joinEarlier(earlier, later, false)!;
    expect((joined.messages as Row[]).map((row) => (row.__openclaw as Row).id)).toEqual(
      rows.slice(5).map((row) => (row.__openclaw as Row).id),
    );
    expect(joined).toMatchObject({ hasMore: true, olderCursor: "c0", totalMessages: 100 });
    expect(joined.nextOffset).toBeUndefined();
    const start = joinEarlier({ messages: rows.slice(0, 20) }, later, false)!;
    expect(start.hasMore).toBe(false);
    expect(start.olderCursor).toBeUndefined();
    expect(start.nextOffset).toBeUndefined();
  });

  it("joins no page read by offset from a transcript of another length, and no empty or reset page", () => {
    const rows = task();
    const later = { messages: rows.slice(20), hasMore: true, nextOffset: 20, totalMessages: 100 };
    expect(
      joinEarlier({ messages: rows.slice(0, 20), totalMessages: 101 }, later, true),
    ).toBeNull();
    expect(
      joinEarlier({ messages: rows.slice(0, 20), totalMessages: 100 }, later, true),
    ).not.toBeNull();
    // A cursor names its row: the transcript's length plays no part.
    expect(
      joinEarlier({ messages: rows.slice(0, 20), totalMessages: 101 }, later, false),
    ).not.toBeNull();
    expect(joinEarlier({ messages: [] }, later, false)).toBeNull();
    expect(
      joinEarlier({ messages: rows.slice(0, 20), windowReset: true }, later, false),
    ).toBeNull();
  });

  it("rows fit a transcript only within what it keeps", () => {
    expect(fitsTranscript(task())).toBe(true);
    clock = 0;
    const many = [
      person("m1", "Read them all.", "run-a"),
      ...run("run-a", MAX_HISTORY_BLOCKS, "Done."),
    ];
    expect(fitsTranscript(many)).toBe(false);
  });

  it("counts what fits with the transcript's own mapping: a gateway's event line is a block of its own", () => {
    const event = {
      role: "user",
      content: "Exec completed (b7d41c2e, code 0, 12s):\nthe command you ran finished",
      timestamp: T0,
      idempotencyKey: "ev-1-key",
      provenance: { kind: "internal_system", sourceTool: "cron" },
      __openclaw: {
        senderIsOwner: false,
        transport: { channel: "webchat", messageId: "ev-1-key" },
        id: "ev-1",
        idempotencyKey: "ev-1-key",
        recordTimestampMs: T0 + 100,
        seq: 3,
      },
    };
    const rows = (n: number) => [event, ...run("woken", n, "Done.")];
    const blocks = (n: number, gatewayEvents: boolean) =>
      mapHistory(rows(n), { gatewayEvents }).reduce((sum, item) => sum + item.blocks.length, 0);
    const n = MAX_HISTORY_BLOCKS - blocks(0, false);
    expect(blocks(n, true)).toBeGreaterThan(blocks(n, false));
    expect(fitsTranscript(rows(n))).toBe(true);
    expect(fitsTranscript(rows(n), { gatewayEvents: true })).toBe(false);
  });

  it("finds a shown item in a whole read by its row, wherever the row stands", () => {
    const items = [
      { id: "m1:0" },
      { id: "run-a-a0:1" },
      { id: "row-2:2" },
      { id: "twice:3" },
      { id: "twice:4" },
    ];
    expect(findHistoryItem(items, "m1:0")).toEqual({ id: "m1:0" });
    expect(findHistoryItem(items, "m1:23")).toEqual({ id: "m1:0" });
    expect(findHistoryItem(items, "run-a-a0:30")).toEqual({ id: "run-a-a0:1" });
    // A row the gateway gave no id is only ever itself, and a row id two items share names neither.
    expect(findHistoryItem(items, "row-2:2")).toEqual({ id: "row-2:2" });
    expect(findHistoryItem(items, "row-2:5")).toBeNull();
    // Once the rows shown were joined with earlier ones, its place names another row: not even itself.
    expect(findHistoryItem(items, "row-2:2", true)).toBeNull();
    expect(findHistoryItem(items, "m1:23", true)).toEqual({ id: "m1:0" });
    expect(findHistoryItem(items, "twice:9")).toBeNull();
    expect(findHistoryItem(items, "twice:4")).toEqual({ id: "twice:4" });
  });
});

describe("a conversation read from a page that begins inside a run (#1670)", () => {
  it("OpenClaw 2026.11.10: reads the rows before it by its cursor, and shows the person's message over the run", async () => {
    const rows = task();
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: rows.slice(0, 20), newerCursor: "newer-1" }
        : {
            messages: rows.slice(20),
            hasMore: true,
            nextOffset: 20,
            olderCursor: "older-1",
            totalMessages: rows.length,
          },
    );
    opened = await openTask({ gateway });
    const asked = gateway.calls("chat.history") as Row[];
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ sessionKey: KEY, limit: 200, cursor: "older-1" });
    expect(asked[1]!.offset).toBeUndefined();
    const transcript = opened.transcript();
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(transcript.items[0]!.role).toBe("user");
    expect(transcript.hasMore).toBe(false);
    expect(transcript.startsInRun).toBeUndefined();
    // The run sits under the message that started it, not under the latest run's.
    const first = transcript.runs.find((each) => each.id === "run-a")!;
    expect(first.anchorItemId).toBe(transcript.items[0]!.id);
  });

  it("OpenClaw 2026.10.6: with no cursor, reads the rows before it by its offset", async () => {
    const rows = task();
    const gateway = historyGateway((params) =>
      params.offset === 20
        ? { messages: rows.slice(0, 20), hasMore: false, offset: 20, totalMessages: rows.length }
        : { messages: rows.slice(20), hasMore: true, nextOffset: 20, totalMessages: rows.length },
    );
    opened = await openTask({ gateway });
    const asked = gateway.calls("chat.history") as Row[];
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ sessionKey: KEY, limit: 200, offset: 20 });
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().startsInRun).toBeUndefined();
  });

  it("a page that begins with the person's message reads nothing before it", async () => {
    const rows = task();
    const gateway = historyGateway(() => ({
      messages: rows.slice(82),
      hasMore: true,
      nextOffset: 82,
      olderCursor: "older-1",
      totalMessages: rows.length,
    }));
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(1);
    expect(texts(opened.client)[0]).toBe("Now list the shaded ones.");
    expect(opened.transcript().startsInRun).toBeUndefined();
  });

  it(`reads at most ${MAX_EARLIER_PAGES} pages before it; past them it shows the latest rows and says earlier ones aren't shown`, async () => {
    const rows = task();
    let older = 0;
    const gateway = historyGateway((params) => {
      if (params.cursor === undefined)
        return {
          messages: rows.slice(30),
          hasMore: true,
          nextOffset: 30,
          olderCursor: "older-0",
          totalMessages: rows.length,
        };
      older += 1;
      // Each page holds two rows of the run, and says there are more before it.
      const end = 30 - 2 * (older - 1);
      return { messages: rows.slice(end - 2, end), olderCursor: `older-${older}` };
    });
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(1 + MAX_EARLIER_PAGES);
    const transcript = opened.transcript();
    expect(transcript.startsInRun).toBe(true);
    expect(transcript.hasMore).toBe(true);
    // The latest rows alone: no row of the pages read before them.
    const before = new Set(rows.slice(0, 30).map((row) => (row.__openclaw as Row).id));
    expect(transcript.items.filter((item) => before.has(item.id.split(":")[0]))).toEqual([]);
    expect(transcript.items.length).toBeGreaterThan(0);
  });

  it("a page before it that fails to come shows the latest rows and says earlier ones aren't shown", async () => {
    const rows = task();
    const gateway = historyGateway((params) => {
      if (params.cursor !== undefined)
        throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
      return {
        messages: rows.slice(20),
        hasMore: true,
        nextOffset: 20,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway });
    const transcript = opened.transcript();
    expect(transcript.status).toBe("ready");
    expect(transcript.startsInRun).toBe(true);
    expect(texts(opened.client)).not.toContain("Please tidy the trail notes.");
  });

  it("rows that would not fit what a transcript keeps are not kept: the latest rows are shown, and the line", async () => {
    clock = 0;
    const rows = [
      person("m1", "Read every trail.", "run-a"),
      ...run("run-a", MAX_HISTORY_BLOCKS, "Every trail is read."),
    ];
    const cut = rows.length - 40;
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: rows.slice(0, cut) }
        : {
            messages: rows.slice(cut),
            hasMore: true,
            olderCursor: "older-1",
            totalMessages: rows.length,
          },
    );
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(2);
    expect(opened.transcript().startsInRun).toBe(true);
    expect(opened.transcript().items).toHaveLength(1);
  });

  it("a run's message already read stays, though reading on for an older run above it stops", async () => {
    clock = 0;
    const older = [person("m0", "Sort the old photos.", "run-0"), ...run("run-0", 30, "Sorted.")];
    const rows = [...older, ...task()];
    // The latest page begins inside run-a; the page before it holds run-a's message and begins
    // inside run-0; the page before that fails.
    const start = older.length + 20;
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-2")
        throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
      if (params.cursor === "older-1")
        return { messages: rows.slice(20, start), olderCursor: "older-2" };
      return {
        messages: rows.slice(start),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(3);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().startsInRun).toBeUndefined();
    expect(opened.transcript().hasMore).toBe(true);
    expect(opened.transcript().runs.find((each) => each.id === "run-0")).toBeUndefined();
  });

  it("a later read that reaches the run's start no longer says earlier messages aren't shown", async () => {
    const rows = task();
    let fail = true;
    const gateway = historyGateway((params) => {
      if (params.cursor !== undefined) {
        if (fail) throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
        return { messages: rows.slice(0, 20) };
      }
      return {
        messages: rows.slice(20),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway });
    expect(opened.transcript().startsInRun).toBe(true);
    fail = false;
    opened.client.closeSession(KEY);
    opened.client.openSession(KEY);
    await until(
      () =>
        opened!.transcript()?.status === "ready" && opened!.transcript().items[0]?.role === "user",
    );
    expect(opened.transcript().startsInRun).toBeUndefined();
  });

  it("a read the task was closed during is dropped, the pages before it included", async () => {
    const rows = task();
    const held = deferred<unknown>();
    const gateway = historyGateway((params) => {
      if (params.sessionKey !== KEY) return { messages: rows.slice(82), hasMore: false };
      if (params.cursor !== undefined) return held.promise;
      return {
        messages: rows.slice(20),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway, key: "agent:otto:other" });
    opened.client.openSession(KEY);
    await until(() =>
      (gateway.calls("chat.history") as Row[]).some(
        (params) => params.sessionKey === KEY && params.cursor !== undefined,
      ),
    );
    opened.client.closeSession(KEY);
    held.resolve({ messages: rows.slice(0, 20) });
    await sleep(50);
    expect(opened.client.state.transcripts[KEY]).toBeUndefined();
  });

  it("a whole read finds an item of the joined page, though the whole read's page begins elsewhere", async () => {
    const rows = task();
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-1") return { messages: rows.slice(0, 20) };
      // The whole read asks for its text in full: it gets the latest rows alone.
      return {
        messages: rows.slice(20),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway });
    const shown = opened.transcript().items.find((item) => item.id.startsWith("m2:"))!;
    expect(shown).toBeDefined();
    const whole = await opened.client.readHistoryItem(KEY, shown.id);
    expect(whole?.id.startsWith("m2:")).toBe(true);
    expect(whole?.id).not.toBe(shown.id);
  });
});
