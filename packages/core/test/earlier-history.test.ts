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
  runStartIndex,
  spliceHeld,
  trimToFit,
  turnCuts,
} from "../src/earlier-history.ts";
import { MAX_HISTORY_BLOCKS } from "../src/state-bounds.ts";
import type { TranscriptItem } from "../src/types.ts";
import { mapHistory } from "../src/mapping.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

type Row = Record<string, unknown>;

/** An item as a whole read gives it, its text blocks each from the row named. */
const item = (id: string, rows: string[] = []): TranscriptItem => ({
  id,
  role: "assistant",
  timestamp: null,
  model: null,
  blocks: rows.map((row) => ({ kind: "text" as const, text: row, messageId: row })),
});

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
      item("m1:0"),
      item("run-a-a0:1"),
      item("row-2:2"),
      item("twice:3"),
      item("twice:4"),
    ];
    expect(findHistoryItem(items, "m1:0")?.id).toBe("m1:0");
    expect(findHistoryItem(items, "m1:23")?.id).toBe("m1:0");
    expect(findHistoryItem(items, "run-a-a0:30")?.id).toBe("run-a-a0:1");
    // A row the gateway gave no id is only ever itself, and a row id two items share names neither.
    expect(findHistoryItem(items, "row-2:2")?.id).toBe("row-2:2");
    expect(findHistoryItem(items, "row-2:5")).toBeNull();
    expect(findHistoryItem(items, "twice:9")).toBeNull();
    expect(findHistoryItem(items, "twice:4")?.id).toBe("twice:4");
    // Once the rows shown were joined with earlier ones, a place names another row: not even itself.
    expect(findHistoryItem(items, "row-2:2", true)).toBeNull();
    expect(findHistoryItem(items, "m1:23", true)?.id).toBe("m1:0");
  });

  it("once joined, an id two items share is no match, though its place matches one of them exactly", () => {
    // Two items share a row id at places 1 and 3; two rows were joined before them, so the first
    // is shown as `twice:3`, the second item's own place in a read of the latest rows.
    const items = [item("a:0"), item("twice:1", ["r1"]), item("b:2"), item("twice:3", ["r3"])];
    expect(findHistoryItem(items, "twice:3", true, ["r1"])).toBeNull();
    expect(findHistoryItem(items, "twice:3", true, ["r3"])).toBeNull();
  });

  it("once joined, an item whose first row is on an earlier page is found by the text it shows", () => {
    // Its first row, a tool call, came from the page before; its reply is on the latest page.
    // A read of the latest rows: the turn begins there at a later row, with the same reply.
    const items = [item("result-row:0", ["reply-row"]), item("m2:5", ["m2"])];
    expect(findHistoryItem(items, "call-row:40", true, ["reply-row"])?.id).toBe("result-row:0");
    // Not joined, or no text of the shown item in any read item: none.
    expect(findHistoryItem(items, "gone:40", false, ["reply-row"])).toBeNull();
    expect(findHistoryItem(items, "gone:40", true, ["elsewhere"])).toBeNull();
  });

  it("joins no page of another session, though the gateway counted as many rows for it", () => {
    const rows = task();
    const later = { messages: rows.slice(20), totalMessages: 100, sessionId: "s-new" };
    expect(
      joinEarlier(
        { messages: rows.slice(0, 20), totalMessages: 100, sessionId: "s-old" },
        later,
        true,
      ),
    ).toBeNull();
    expect(
      joinEarlier(
        { messages: rows.slice(0, 20), totalMessages: 100, sessionId: "s-new" },
        later,
        true,
      ),
    ).not.toBeNull();
  });

  it("a page that begins with a message from another conversation begins where its run starts", () => {
    const opener = {
      role: "assistant",
      content: [{ type: "text", text: "Marlow asks: which trails are shaded?" }],
      provenance: { kind: "inter_session" },
      __openclaw: { id: "x1", idempotencyKey: "run-x:user", runId: "run-x" },
    };
    expect(runCutAtStart([opener, ...run("run-x", 1, "Two are.")])).toBeNull();
    // Its start, when the rows above it are another run's, or a steer: the opener itself.
    const steer = {
      role: "user",
      content: [{ type: "text", text: "Also the creek loop." }],
      __openclaw: { id: "s9", idempotencyKey: "steer-9" },
    };
    const rows = [steer, opener, ...run("run-x", 1, "Two are.")];
    expect(runStartIndex(rows, "run-x", false)).toBe(1);
  });

  it("a run's own start is its keyed row, or the row after an older run: never a steer into it", () => {
    clock = 0;
    const steer = {
      role: "user",
      content: [{ type: "text", text: "Only the shaded ones, please." }],
      timestamp: at(),
      __openclaw: { id: "s1", idempotencyKey: "steer-1" },
    };
    const own = person("m1", "Please tidy the trail notes.", "run-a");
    const calls = run("run-a", 4, "Done.").slice(0, -1);
    // A steer above the run's rows is not its start; its keyed row is.
    expect(runStartIndex([steer, ...calls], "run-a", false)).toBeNull();
    expect(
      runStartIndex([own, ...calls.slice(0, 2), steer, ...calls.slice(2)], "run-a", false),
    ).toBe(0);
    // With no keyed row, it starts after an older run's last row, or at the transcript's start.
    const older = run("run-0", 2, "Sorted.");
    expect(runStartIndex([...older, steer, ...calls], "run-a", false)).toBe(older.length);
    expect(runStartIndex([steer, ...calls], "run-a", true)).toBe(0);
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
    // The page before shows run-a's own start: nothing more is read.
    expect(gateway.calls("chat.history")).toHaveLength(2);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().startsInRun).toBeUndefined();
    expect(opened.transcript().hasMore).toBe(true);
    expect(opened.transcript().runs.find((each) => each.id === "run-0")).toBeUndefined();
    // The older run's rows are held, not shown, with the cursor above them: more can be read.
    expect(opened.transcript().earlierLimit).toBeUndefined();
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
    // The same open task, read again.
    opened.client.reloadSession(KEY);
    await until(
      () =>
        opened!.transcript()?.status === "ready" && opened!.transcript().items[0]?.role === "user",
    );
    expect(opened.transcript().startsInRun).toBeUndefined();
  });

  it("a steer at the top of the page before is read past, to the message that started the run", async () => {
    const rows = task();
    const steer = {
      role: "user",
      content: [{ type: "text", text: "Only the shaded ones, please." }],
      timestamp: T0 + 500,
      __openclaw: { id: "s1", idempotencyKey: "steer-1" },
    };
    // run-a's message and first rows; then a steer into it and more of its rows; then the latest page.
    const all = [...rows.slice(0, 10), steer, ...rows.slice(10)];
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-2") return { messages: all.slice(0, 10) };
      if (params.cursor === "older-1")
        return { messages: all.slice(10, 30), olderCursor: "older-2" };
      return {
        messages: all.slice(30),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: all.length,
      };
    });
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(3);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().startsInRun).toBeUndefined();
  });

  it("a steer met where the pages run out is no start: the latest rows, and the line", async () => {
    const rows = task();
    const steer = (n: number) => ({
      role: "user",
      content: [{ type: "text", text: `Steer ${n}.` }],
      timestamp: T0 + n,
      __openclaw: { id: `s${n}`, idempotencyKey: `steer-${n}` },
    });
    let page = 0;
    const gateway = historyGateway((params) => {
      if (params.cursor === undefined)
        return {
          messages: rows.slice(60),
          hasMore: true,
          olderCursor: "older-0",
          totalMessages: 200,
        };
      page += 1;
      // Each page before begins with a steer into run-a and holds more of run-a's rows.
      return {
        messages: [steer(page), ...rows.slice(60 - 10 * page, 70 - 10 * page)],
        olderCursor: `older-${page}`,
      };
    });
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(1 + MAX_EARLIER_PAGES);
    expect(opened.transcript().startsInRun).toBe(true);
    expect(texts(opened.client).some((each) => each.startsWith("Steer"))).toBe(false);
  });

  it("a latest page that begins with a steer is read past, to the message that started its run", async () => {
    const rows = task();
    const steer = {
      role: "user",
      content: [{ type: "text", text: "Only the shaded ones, please." }],
      timestamp: T0 + 500,
      __openclaw: { id: "s1", idempotencyKey: "steer-1" },
    };
    const all = [...rows.slice(0, 30), steer, ...rows.slice(30)];
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: all.slice(0, 30) }
        : {
            messages: all.slice(30),
            hasMore: true,
            olderCursor: "older-1",
            totalMessages: all.length,
          },
    );
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(2);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
  });

  it("a cursor named again is not read again", async () => {
    const rows = task();
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: rows.slice(20, 30), olderCursor: "older-1" }
        : {
            messages: rows.slice(30),
            hasMore: true,
            olderCursor: "older-1",
            totalMessages: rows.length,
          },
    );
    opened = await openTask({ gateway });
    expect(gateway.calls("chat.history")).toHaveLength(2);
    expect(opened.transcript().startsInRun).toBe(true);
  });

  it("Show all finds the text of a bot's turn whose first row came from the page before", async () => {
    const rows = task();
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: rows.slice(0, 20) }
        : {
            messages: rows.slice(20),
            hasMore: true,
            olderCursor: "older-1",
            totalMessages: rows.length,
          },
    );
    opened = await openTask({ gateway });
    const shown = opened
      .transcript()
      .items.find((each) =>
        each.blocks.some(
          (block) => block.kind === "text" && block.text === "The trail notes are tidy.",
        ),
      )!;
    expect(shown.id.startsWith("run-a-a0:")).toBe(true);
    const whole = await opened.client.readHistoryItem(KEY, shown.id);
    expect(
      whole?.blocks.some(
        (block) => block.kind === "text" && block.text === "The trail notes are tidy.",
      ),
    ).toBe(true);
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

describe("the rows a task showed, kept for its next read (#1670)", () => {
  const ids = (page: Row) =>
    (page.messages as Row[]).map((row) => (row.__openclaw as Row).id as string);

  it("joins a page to the held rows where it begins among them, their word on what is before carried over", () => {
    const rows = task();
    const held = { messages: rows.slice(10), hasMore: true, olderCursor: "c0", totalMessages: 100 };
    const page = {
      messages: rows.slice(30),
      hasMore: true,
      olderCursor: "c-late",
      totalMessages: 102,
    };
    const joined = spliceHeld(held, page)!;
    expect(ids(joined)).toEqual(ids({ messages: rows.slice(10) }));
    expect(joined).toMatchObject({ hasMore: true, olderCursor: "c0", totalMessages: 102 });
  });

  it("moves an offset on by the rows the transcript gained, counted from its end", () => {
    const rows = task();
    const held = { messages: rows.slice(10), hasMore: true, nextOffset: 40, totalMessages: 100 };
    const page = { messages: rows.slice(30), hasMore: true, nextOffset: 70, totalMessages: 103 };
    expect(spliceHeld(held, page)).toMatchObject({ nextOffset: 43, hasMore: true });
    // The held rows reach the transcript's start: nothing before them, whatever the page says.
    const whole = spliceHeld({ messages: rows, hasMore: false, totalMessages: 100 }, page)!;
    expect(whole.hasMore).toBe(false);
    expect(whole.nextOffset).toBeUndefined();
  });

  it("joins nothing where the page doesn't begin among the held rows after their first, or is another session's", () => {
    const rows = task();
    const held = {
      messages: rows.slice(10, 40),
      hasMore: true,
      olderCursor: "c0",
      sessionId: "s1",
    };
    expect(spliceHeld(held, { messages: rows.slice(50) })).toBeNull();
    expect(spliceHeld(held, { messages: rows.slice(10) })).toBeNull();
    expect(spliceHeld(held, { messages: [{ role: "user", content: [] }] })).toBeNull();
    expect(spliceHeld(held, { messages: rows.slice(20), sessionId: "s2" })).toBeNull();
    expect(spliceHeld(held, { messages: rows.slice(20), sessionId: "s1" })).not.toBeNull();
  });
});

describe("reaching the top of a conversation (#1670)", () => {
  /** The latest page begins with the second message; the first message and its run are before it. */
  function earlierGateway(
    rows: Row[],
    earlier: () => unknown = () => ({ messages: rows.slice(0, 82) }),
  ) {
    let latest = rows.slice(82);
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-1") return earlier();
      return {
        messages: latest,
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    return { gateway, setLatest: (next: Row[]) => (latest = next) };
  }
  const cursors = (gateway: ReturnType<typeof grantingGateway>) =>
    (gateway.calls("chat.history") as Row[]).filter((params) => params.cursor !== undefined);

  it("reads the page before what is shown, and shows it above", async () => {
    const rows = task();
    const { gateway } = earlierGateway(rows);
    opened = await openTask({ gateway });
    expect(texts(opened.client)[0]).toBe("Now list the shaded ones.");
    expect(opened.transcript().hasMore).toBe(true);
    expect(cursors(gateway)).toHaveLength(0);
    await opened.client.loadEarlier(KEY);
    expect(cursors(gateway)).toEqual([expect.objectContaining({ cursor: "older-1", limit: 200 })]);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().hasMore).toBe(false);
    expect(opened.transcript().earlierLimit).toBeUndefined();
  });

  it("what the reader loaded stays through later reads, new rows and all, with no request before the latest", async () => {
    const rows = task();
    const { gateway, setLatest } = earlierGateway(rows);
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    const asked = gateway.calls("chat.history").length;
    // The conversation goes on: the latest page now begins two rows later and ends two later.
    const more = [...run("run-c", 1, "One more trail is shaded.")];
    setLatest([...rows.slice(84), ...more]);
    opened.client.reloadSession(KEY);
    await until(() => texts(opened!.client).at(-1) === "One more trail is shaded.");
    expect(gateway.calls("chat.history").length).toBe(asked + 1);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().hasMore).toBe(false);
  });

  it("a page before that would pass what a transcript keeps is not joined: what is shown stays, and says no more is kept", async () => {
    clock = 0;
    const rows = [
      person("m1", "Read every trail.", "run-a"),
      ...run("run-a", MAX_HISTORY_BLOCKS, "Every trail is read."),
      person("m2", "Now the shaded ones.", "run-b"),
      ...run("run-b", 2, "Two are shaded."),
    ];
    const start = rows.length - 6;
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: rows.slice(0, start) }
        : {
            messages: rows.slice(start),
            hasMore: true,
            olderCursor: "older-1",
            totalMessages: rows.length,
          },
    );
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(cursors(gateway)).toHaveLength(1);
    expect(texts(opened.client)[0]).toBe("Now the shaded ones.");
    expect(opened.transcript().earlierLimit).toBe(true);
    // It asks no more.
    await opened.client.loadEarlier(KEY);
    expect(cursors(gateway)).toHaveLength(1);
  });

  it("a page before that fails to come leaves what is shown, and can be asked again", async () => {
    const rows = task();
    let fail = true;
    const { gateway } = earlierGateway(rows, () => {
      if (fail) throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
      return { messages: rows.slice(0, 82) };
    });
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Now list the shaded ones.");
    expect(opened.transcript().earlierLimit).toBeUndefined();
    expect(opened.transcript().status).toBe("ready");
    fail = false;
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
  });

  it("a page before that begins inside an older run shows what it brought from a run's start, and reads on from above it later", async () => {
    clock = 0;
    const older = [person("m0", "Sort the old photos.", "run-0"), ...run("run-0", 30, "Sorted.")];
    const rows = [...older, ...task()];
    const latest = older.length + 82;
    let fail = true;
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-2") {
        if (fail) throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
        return { messages: rows.slice(0, 20) };
      }
      // Inside run-0, then run-a's message and run, up to the latest page's first row.
      if (params.cursor === "older-1")
        return { messages: rows.slice(20, latest), olderCursor: "older-2" };
      return {
        messages: rows.slice(latest),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
    });
    opened = await openTask({ gateway });
    expect(texts(opened.client)[0]).toBe("Now list the shaded ones.");
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().runs.find((each) => each.id === "run-0")).toBeUndefined();
    expect(opened.transcript().earlierLimit).toBeUndefined();
    // The page above the held rows fails: nothing changes, and it can be asked again.
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    expect(opened.transcript().earlierLimit).toBeUndefined();
    fail = false;
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Sort the old photos.");
    expect(opened.transcript().hasMore).toBe(false);
  });

  it("a reload at the limit keeps what was loaded, less the oldest turns, and says earlier ones aren't shown", async () => {
    clock = 0;
    const message = (n: number): Row => ({
      role: "user",
      content: [{ type: "text", text: `Message ${n}` }],
      timestamp: at(),
      __openclaw: { id: `u${n}`, idempotencyKey: `send-${n}` },
    });
    const all = Array.from({ length: 201 }, (_, n) => message(n + 1));
    let latest = all.slice(198, 200);
    let total = 200;
    const gateway = historyGateway((params) =>
      params.cursor === "older-1"
        ? { messages: all.slice(0, 198) }
        : { messages: latest, hasMore: true, olderCursor: "older-1", totalMessages: total },
    );
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(opened.transcript().items).toHaveLength(200);
    expect(texts(opened.client)[0]).toBe("Message 1");
    // One more message arrives; the task is read again.
    latest = all.slice(199, 201);
    total = 201;
    opened.client.reloadSession(KEY);
    await until(() => texts(opened!.client).at(-1) === "Message 201");
    expect(opened.transcript().items).toHaveLength(200);
    expect(texts(opened.client)[0]).toBe("Message 2");
    expect(opened.transcript().earlierLimit).toBe(true);
  });

  it("trimming to fit never cuts a turn in half: what stays begins at a turn's own start", () => {
    const rows = task();
    // run-a's turn is rows 0 to 81, run-b's 82 on: the only cut inside them is between the turns.
    expect(turnCuts(rows)).toEqual([82]);
    const fitsAfter = (from: number) => (page: Row) =>
      (page.messages as Row[]).length <= rows.length - from;
    expect(trimToFit({ messages: rows }, 0, rows.length, fitsAfter(1))).toBe(82);
    expect(trimToFit({ messages: rows }, 0, 81, fitsAfter(1))).toBeNull();
  });

  it("an earlier page asked for while a read is under way is not read once the last view closes", async () => {
    const rows = task();
    const held = deferred<unknown>();
    let holding = false;
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-1") return { messages: rows.slice(0, 82) };
      const page = {
        messages: rows.slice(82),
        hasMore: true,
        olderCursor: "older-1",
        totalMessages: rows.length,
      };
      return holding ? held.promise.then(() => page) : page;
    });
    opened = await openTask({ gateway });
    // A send keeps the task followed after its view closes.
    gateway.handlers["chat.send"] = () => new Promise(() => {});
    opened.client.sendMessage(KEY, "One more trail.");
    await until(() => opened!.transcript().outbox.length === 1);
    holding = true;
    opened.client.reloadSession(KEY);
    await until(() => gateway.calls("chat.history").length === 2);
    const asked = opened.client.loadEarlier(KEY);
    opened.client.closeSession(KEY);
    holding = false;
    held.resolve(undefined);
    await asked;
    await sleep(50);
    expect(
      (gateway.calls("chat.history") as Row[]).some((params) => params.cursor !== undefined),
    ).toBe(false);
  });

  it("a task let go and opened again starts from its latest rows", async () => {
    const rows = task();
    const { gateway } = earlierGateway(rows);
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    opened.client.closeSession(KEY);
    opened.client.openSession(KEY);
    await until(() => opened!.transcript()?.status === "ready");
    expect(texts(opened.client)[0]).toBe("Now list the shaded ones.");
  });

  it("a new connection starts from the latest rows: what one gateway gave is never joined to another's", async () => {
    const rows = task();
    const { gateway } = earlierGateway(rows);
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(texts(opened.client)[0]).toBe("Please tidy the trail notes.");
    const before = gateway.calls("chat.history").length;
    gateway.dropAll();
    await until(
      () =>
        gateway.calls("chat.history").length > before &&
        opened!.transcript()?.status === "ready" &&
        texts(opened!.client)[0] === "Now list the shaded ones.",
      8000,
    );
  });

  it("a task with nothing before what it shows asks for nothing", async () => {
    const rows = task();
    const gateway = historyGateway(() => ({ messages: rows, hasMore: false }));
    opened = await openTask({ gateway });
    await opened.client.loadEarlier(KEY);
    expect(gateway.calls("chat.history")).toHaveLength(1);
  });
});
