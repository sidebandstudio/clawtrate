// The order of a chat's runs in the app, as the engine keeps it, also once its older messages are
// loaded a page at a time. Every text is invented, and no agent runs.
import { randomUUID } from "node:crypto";
import type { Snapshot } from "../../engine/src/types.ts";
import { expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import {
  applyEvents,
  earlierFrom,
  fromSnapshot,
  newestRun,
  olderAgain,
  withEarlier,
  withPageBelow,
  type EarlierPage,
  type PageBelow,
  type TaskRecord,
} from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

/** A chat, and what the person and the engine do in it. */
function chat() {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  let at = 5000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    at += 1;
    const result = record.commit({ id: `c-${at}`, kind, payload, at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const send = (text: string) => {
    const { payload } = commit("message.send", { taskId, text }).events[0]!;
    return { messageId: String(payload.messageId), turnId: String(payload.startsTurn) };
  };
  const answers = (turnId: string) => {
    commit("turn.begin", { turnId, canSteer: false });
    commit("turn.message", { turnId, messageId: `${turnId}/r`, text: "Done.", whole: true });
    commit("turn.end", { turnId, status: "finished" });
  };
  /** The person's clock is set back. */
  const back = (ms: number) => void (at -= ms);
  return { record, taskId, commit, send, answers, back };
}

/** How a run ends that never began. */
const NEVER = { status: "failed", failureMessage: "It can't start." };

/** The chat as an app has it with its newest `limit` messages, and then after each older page. */
function* loaded(
  { record, taskId }: ReturnType<typeof chat>,
  limit: number,
  { withWaits = true, withOrder = true } = {},
) {
  const read = record.readers()["task.history"]!;
  const snapshot = record.snapshot(taskId, limit) as Snapshot;
  // Older engines sent the waiting runs without their messages.
  if (!withWaits) delete snapshot.waits;
  let held = fromSnapshot({ t: "task.snapshot", taskId, ...snapshot, task: snapshot.task ?? null });
  yield held;
  while (held.earlier) {
    const { value } = read({ taskId, before: earlierFrom(held), limit }) as {
      value: EarlierPage;
    };
    // Nor did they say the order of a page's runs.
    if (!withOrder) delete value.order;
    held = withEarlier(held, value);
    yield held;
  }
}

it.each([1, 2, 3, 4, 5, 100])(
  "#6412: a chat's runs stay in the order they went in as its older messages load, %s at a time",
  (limit) => {
    const e = chat();
    // Its question stays open, so the app has this run whatever page its message is on.
    const asks = e.send("One").turnId;
    e.commit("turn.begin", { turnId: asks, canSteer: false });
    const question = { kind: "question", status: "open", prompt: "Which?" };
    const options = [{ id: "a", label: "This" }];
    e.commit("turn.request", { turnId: asks, requestId: "ask", ...question, options });
    e.commit("turn.end", { turnId: asks, status: "finished" });
    const never = e.send("Never begun").turnId;
    e.commit("turn.end", { turnId: never, ...NEVER });
    e.answers(e.send("Answered").turnId);
    const waits = e.send("Two");
    const sentAhead = e.send("Three");
    const last = e.send("Four");
    // "Three" goes ahead of "Two", and "Four" waits behind both.
    e.commit("queued.send-now", { messageId: sentAhead.messageId });
    e.answers(sentAhead.turnId);
    e.commit("queued.cancel", { taskId: e.taskId, messageId: last.messageId });
    e.commit("turn.begin", { turnId: waits.turnId, canSteer: false });
    const failure = { status: "failed", failureKind: "usage-limit", failureMessage: "Later." };
    e.commit("turn.end", { turnId: waits.turnId, ...failure, resetsAt: 50_000 });
    const kept = e.record.snapshot(e.taskId).turns.map(({ id }) => id);
    expect(kept).toHaveLength(5);
    expect(kept.slice(0, 2)).toEqual([asks, never]);
    expect(kept.slice(3)).toEqual([sentAhead.turnId, waits.turnId]);
    for (const held of loaded(e, limit)) {
      const ids = new Set(held.turns.map(({ id }) => id));
      expect(held.turns.map(({ id }) => id)).toEqual(kept.filter((id) => ids.has(id)));
      if (held.earlier) continue;
      // The run that failed is the chat's last, which is where Try again stands.
      const { runs } = transcriptOf(e.taskId, held, 60_000, undefined, [], {});
      expect(runs.map(({ id }) => id)).toEqual(kept);
      expect(runs.at(-1)!.state).toBe("failed");
    }
  },
);

it("#6412: a run that never began stays before the one it was sent ahead of, which the app has already", () => {
  const e = chat();
  const first = e.send("One").turnId;
  e.answers(first);
  const asks = e.send("Two").turnId;
  const ahead = e.send("Three");
  e.commit("queued.send-now", { messageId: ahead.messageId });
  e.commit("turn.end", { turnId: ahead.turnId, ...NEVER });
  // Its question stays open, so the app has this run whatever page its message is on.
  e.commit("turn.begin", { turnId: asks, canSteer: false });
  const question = { kind: "question", status: "open", prompt: "Which?" };
  const options = [{ id: "a", label: "This" }];
  e.commit("turn.request", { turnId: asks, requestId: "ask", ...question, options });
  e.commit("turn.end", { turnId: asks, status: "finished" });
  e.answers(e.send("Four").turnId);
  const kept = e.record.snapshot(e.taskId).turns.map(({ id }) => id);
  expect(kept.slice(0, 3)).toEqual([first, ahead.turnId, asks]);
  const pages = [...loaded(e, 2)].map(({ turns }) => turns.map(({ id }) => id));
  expect(pages[0]).toEqual([asks, kept[3]]);
  expect(pages.at(-1)).toEqual(kept);
});

it.each([true, false])(
  "#6412: a waiting run stays after one that began and is last once it stops on a limit, snapshot includes waiting messages: %s",
  (withWaits) => {
    const e = chat();
    const began = e.send("One").turnId;
    e.commit("turn.begin", { turnId: began, canSteer: false });
    const waits = e.send("Two").turnId;
    for (const n of [1, 2]) {
      const reply = { messageId: `${began}/${n}`, text: "Done.", whole: true };
      e.commit("turn.message", { turnId: began, ...reply });
    }
    const taken = [e.send("Three"), e.send("Four")];
    e.commit("turn.end", { turnId: began, status: "finished" });
    const kept = [began, waits, ...taken.map(({ turnId }) => turnId)];
    expect(e.record.snapshot(e.taskId).turns.map(({ id }) => id)).toEqual(kept);
    const pages = [...loaded(e, 2, { withWaits })];
    expect(pages.map(({ turns }) => turns.map(({ id }) => id))).toEqual([
      kept.slice(1),
      kept,
      kept,
    ]);

    const failure = { status: "failed", failureKind: "usage-limit", failureMessage: "Later." };
    const events = [
      ...taken.map(({ messageId }) => e.commit("queued.cancel", { taskId: e.taskId, messageId })),
      e.commit("turn.begin", { turnId: waits, canSteer: false }),
      e.commit("turn.end", { turnId: waits, ...failure, resetsAt: 50_000 }),
    ].flatMap((each) => each.events);
    for (const page of pages.slice(1)) {
      const { runs } = transcriptOf(e.taskId, applyEvents(page, events), 60_000, undefined, [], {});
      expect(runs.at(-1)).toMatchObject({ id: waits, state: "failed" });
    }
  },
);

it("#6412: a run that ended without beginning stays after the one before it that still waits", () => {
  const e = chat();
  const began = e.send("One").turnId;
  e.commit("turn.begin", { turnId: began, canSteer: false });
  const waits = e.send("Two").turnId;
  const never = e.send("Three").turnId;
  e.commit("turn.end", { turnId: never, ...NEVER });
  const kept = [began, waits, never, e.send("Four").turnId];
  expect(e.record.snapshot(e.taskId).turns.map(({ id }) => id)).toEqual(kept);
  const pages = [...loaded(e, 1)].map(({ turns }) => turns.map(({ id }) => id));
  expect(pages[0]).not.toContain(never);
  for (const page of pages) expect(page).toEqual(kept.filter((id) => page.includes(id)));
  expect(pages.at(-1)).toEqual(kept);
});

const LIMIT = { status: "failed", failureKind: "usage-limit", failureMessage: "Later." };
const idsOf = ({ turns }: { turns: readonly { id: string }[] }) => turns.map(({ id }) => id);

it("#6412: a run sent ahead that never began stays before the one it went ahead of, which loads later", () => {
  const e = chat();
  const waits = e.send("One").turnId;
  const ahead = e.send("Two");
  e.commit("queued.send-now", { messageId: ahead.messageId });
  e.commit("turn.end", { turnId: ahead.turnId, ...NEVER });
  e.commit("turn.begin", { turnId: waits, canSteer: false });
  e.commit("turn.end", { turnId: waits, ...LIMIT, resetsAt: 50_000 });
  const pages = [...loaded(e, 1)].map(idsOf);
  expect(pages).toEqual([[ahead.turnId], [ahead.turnId, waits]]);
});

it("#6412: a run the app has only the replies of stays after one sent ahead of it that never began", () => {
  const e = chat();
  const waits = e.send("One").turnId;
  const ahead = e.send("Two");
  e.commit("queued.send-now", { messageId: ahead.messageId });
  e.commit("turn.end", { turnId: ahead.turnId, ...NEVER });
  e.commit("turn.begin", { turnId: waits, canSteer: false });
  for (const n of [1, 2]) {
    const reply = { messageId: `${waits}/${n}`, text: "Done.", whole: true };
    e.commit("turn.message", { turnId: waits, ...reply });
  }
  e.commit("turn.end", { turnId: waits, ...LIMIT, resetsAt: 50_000 });
  const kept = [ahead.turnId, waits];
  expect(idsOf(e.record.snapshot(e.taskId))).toEqual(kept);
  const [opened] = loaded(e, 2);
  let held = opened!;
  expect(held.messages.map(({ turnId }) => turnId)).toEqual([waits, waits]);
  const pages: string[][] = [];
  while (held.earlier) {
    const read = { taskId: e.taskId, before: earlierFrom(held), limit: 1 };
    const { value } = e.record.readers()["task.history"]!(read) as { value: EarlierPage };
    held = withEarlier(held, value);
    pages.push(idsOf(held));
  }
  expect(pages).toEqual([kept, kept]);
});

it.each([true, false])(
  "#6412: two runs stay in order when the clock went back between them, engine says the order: %s",
  (withOrder) => {
    const e = chat();
    const first = e.send("One").turnId;
    e.answers(first);
    e.back(1000);
    const last = e.send("Two").turnId;
    e.commit("turn.begin", { turnId: last, canSteer: false });
    e.commit("turn.end", { turnId: last, ...LIMIT, resetsAt: 50_000 });
    expect(idsOf(e.record.snapshot(e.taskId))).toEqual([first, last]);
    const pages = [...loaded(e, 1, { withOrder })].map(idsOf);
    expect(pages[0]).toEqual([last]);
    expect(pages.at(-1)).toEqual([first, last]);
  },
);

it("#6412: runs go by their messages when none beside a page's was sent", () => {
  const e = chat();
  const ids = ["One", "Two", "Three", "Four"].map((text) => {
    const { turnId } = e.send(text);
    e.answers(turnId);
    return turnId;
  });
  const [held] = loaded(e, 2);
  // "Three" was too large to send, so the page is read before it.
  const { messageId } = e.record.snapshot(e.taskId).turns[2]!;
  const { value } = e.record.readers()["task.history"]!({
    taskId: e.taskId,
    before: messageId,
    limit: 100,
  }) as { value: EarlierPage };
  expect(idsOf(held!)).toEqual([ids[3]]);
  expect(value.order).toEqual(ids.slice(0, 3));
  expect(idsOf(withEarlier(held!, value))).toEqual([ids[0], ids[1], ids[3]]);
});

it("#6412: a page's newest run alone, as one too large to send whole is read, goes in its place", () => {
  const e = chat();
  e.answers(e.send("One").turnId);
  const waits = e.send("Two").turnId;
  const ahead = e.send("Three");
  e.commit("queued.send-now", { messageId: ahead.messageId });
  e.commit("turn.end", { turnId: ahead.turnId, ...NEVER });
  e.commit("turn.begin", { turnId: waits, canSteer: false });
  e.commit("turn.end", { turnId: waits, ...LIMIT, resetsAt: 50_000 });
  const [held] = loaded(e, 1);
  const before = earlierFrom(held!);
  const { value } = e.record.readers()["task.history"]!({
    taskId: e.taskId,
    before,
    limit: 100,
  }) as {
    value: EarlierPage;
  };
  expect(value.messages.length).toBeGreaterThan(1);
  expect(idsOf(withEarlier(held!, newestRun(value)))).toEqual([ahead.turnId, waits]);
});

it("#6412: a chat sent anew keeps the order of the older runs the app has", () => {
  const e = chat();
  const waits = e.send("One").turnId;
  const ahead = e.send("Two");
  e.commit("queued.send-now", { messageId: ahead.messageId });
  e.commit("turn.end", { turnId: ahead.turnId, ...NEVER });
  e.commit("turn.begin", { turnId: waits, canSteer: false });
  e.commit("turn.end", { turnId: waits, ...LIMIT, resetsAt: 50_000 });
  const held = [...loaded(e, 1)].at(-1)!;
  const snapshot = e.record.snapshot(e.taskId, 1) as Snapshot;
  const now = { ...snapshot, task: snapshot.task ?? null, upToDate: true as const };
  const again = fromSnapshot({ t: "task.snapshot", taskId: e.taskId, ...now }, held);
  expect(idsOf(again)).toEqual([ahead.turnId, waits]);
});

it.each([1, 2, 3, 100])(
  "#5979: a chat's runs stay in the order they went in as it is read downwards and read again, %s at a time",
  (limit) => {
    const e = chat();
    e.answers(e.send("One").turnId);
    const waits = e.send("Two").turnId;
    const ahead = e.send("Three");
    e.commit("queued.send-now", { messageId: ahead.messageId });
    e.answers(ahead.turnId);
    e.commit("turn.begin", { turnId: waits, canSteer: false });
    e.commit("turn.end", { turnId: waits, ...LIMIT, resetsAt: 50_000 });
    e.answers(e.send("Four").turnId);
    const { messages, turns } = e.record.snapshot(e.taskId);
    const kept = turns.map(({ id }) => id);
    expect(kept.slice(1, 3)).toEqual([ahead.turnId, waits]);
    const below = (ordinal: number, most = limit) => {
      const read = { taskId: e.taskId, below: ordinal, limit: most };
      return (e.record.readers()["task.history"]!(read) as { value: PageBelow }).value;
    };
    const first = messages[0]!.ordinal;
    const [newest] = loaded(e, 2);

    // The reader is at "One", with all between it and "Four" let go.
    const top = below(first - 1, 2);
    const gap = { after: top.through, before: newest!.messages[0]!.ordinal };
    let held: TaskRecord = { ...withEarlier(newest!, top), gap };
    expect(idsOf(held)).toEqual([kept[0], kept[3]]);
    while (held.gap) {
      held = withPageBelow(held, below(held.gap.after));
      const here = idsOf(held);
      expect(here).toEqual(kept.filter((id) => here.includes(id)));
    }
    expect(idsOf(held)).toEqual(kept);

    // A snapshot can't say what became of the older part, so it is read again.
    const through = gap.before - 1;
    const pages: PageBelow[] = [];
    for (let from = first - 1; from < through; from = pages.at(-1)!.through)
      pages.push(below(from));
    expect(idsOf(olderAgain(held, { from: first, through }, pages))).toEqual(kept);
  },
);
