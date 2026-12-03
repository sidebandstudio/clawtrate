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
  spliceHeld,
} from "../src/earlier-history.ts";
import { MAX_HISTORY_BLOCKS } from "../src/state-bounds.ts";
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
    expect(findHistoryItem(items, "row-2:5")).toBeNull();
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
    // Nothing older is read: the page before pointed above rows not shown.
    expect(opened.transcript().earlierLimit).toBe(true);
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

  it("a page before that begins inside an older run, the rest failing to come, shows what it brought from a run's start", async () => {
    clock = 0;
    const older = [person("m0", "Sort the old photos.", "run-0"), ...run("run-0", 30, "Sorted.")];
    const rows = [...older, ...task()];
    const latest = older.length + 82;
    const gateway = historyGateway((params) => {
      if (params.cursor === "older-2")
        throw new GatewayError({ code: "UNAVAILABLE", message: "busy" });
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
    expect(opened.transcript().earlierLimit).toBe(true);
    expect(opened.transcript().runs.find((each) => each.id === "run-0")).toBeUndefined();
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
