import { createRequire } from "node:module";
import {
  badgeCount,
  emptyActivity,
  initialState,
  type Transcript,
  type Bot,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { useSelection } from "../src/selection.ts";
import { isUnread, markSeen, unreadReplies } from "../src/unread.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { update(element: unknown): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

const task = (updatedAt: number, unread = true): Task => ({
  key: "agent:otto:backup-check",
  botId: "otto",
  sessionId: "s",
  title: "Weekly backup check",
  preview: null,
  updatedAt,
  status: "done",
  unread,
});

it("#6366: Unread includes my marks in shared chats and keeps decisions separate", () => {
  const bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const other = { ...task(1), cantWrite: true as const };
  const mine = { ...task(2), key: "agent:otto:mine" };
  const post: Task = {
    ...task(3),
    key: "agent:otto:post",
    serviceWaits: [{ seq: 1, stands: "post", service: "slack", place: null, at: 3 }],
  };
  const empty = { ...task(4), key: "agent:otto:empty", noMessages: true as const };
  const marked = { ...empty, key: "agent:otto:marked", unreadMarker: 4 };
  const shared = { ...other, key: "shared", whose: { name: "Robin" }, unreadMarker: 5 };
  const asking: Task = { ...marked, key: "asking", status: "running", openRequests: ["ask"] };
  const queued: Task = { ...asking, key: "queued", status: "queued" };
  const unknown: Task = { ...marked, key: "unknown", status: "running" };
  const state = {
    ...initialState,
    tasksByBot: { otto: [marked, empty, other, mine, post, shared, asking, queued, unknown] },
  };
  expect(unreadReplies([bot], state, {}, null)).toEqual([
    { bot, task: shared },
    { bot, task: mine },
    { bot, task: marked },
  ]);
  expect(unreadReplies([bot], state, markSeen({}, shared), mine.key)).toEqual([
    { bot, task: marked },
  ]);

  for (const status of ["running", "queued"] as const) {
    const whole = { ...mine, status, openRequests: [] };
    const partial = { ...whole, key: "partial", replyInProgress: true as const };
    const working = { ...state, tasksByBot: { otto: [whole, partial] } };
    expect(unreadReplies([bot], working, {}, null)).toEqual([{ bot, task: whole }]);
  }

  const chat: Transcript = {
    ...emptyActivity,
    sessionKey: unknown.key,
    status: "ready",
    loadedAt: 7,
    items: [],
    runs: [],
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    hasMore: false,
    error: null,
  };
  const listed = (history: Transcript) =>
    unreadReplies(
      [bot],
      {
        ...state,
        connection: { ...state.connection, connectedAt: 7 },
        tasksByBot: { otto: [unknown] },
        transcripts: { [unknown.key]: history },
      },
      {},
      null,
    );
  expect(listed({ ...chat, behind: true })).toEqual([]);
  expect(listed({ ...chat, loadedAt: 6 })).toEqual([]);
  expect(listed(chat)).toEqual([{ bot, task: unknown }]);
});

describe("unread dots (C7)", () => {
  it("stays cleared after the viewer reads a task", () => {
    const seen = markSeen({}, task(100));
    expect(isUnread(task(100), {})).toBe(true);
    expect(isUnread(task(100), seen)).toBe(false);
  });

  it("returns only for newer activity", () => {
    const seen = markSeen({}, task(100));
    expect(isUnread(task(150), seen)).toBe(true);
  });

  it("#6366: a newer manual mark counts even if the last message is unchanged", () => {
    const reply = task(100);
    const marked = { ...reply, unreadMarker: 120 };
    const seen = markSeen({}, reply);
    expect(isUnread(marked, seen)).toBe(true);
    const readAgain = markSeen(seen, marked);
    expect(isUnread(marked, readAgain)).toBe(false);
    expect(isUnread({ ...marked, unreadMarker: 130 }, readAgain)).toBe(true);
    expect(isUnread(task(140), readAgain)).toBe(true);
  });

  it("#6366: leaving during a marked reply does not hide its end from a read-only viewer", () => {
    const done = { ...task(100), unreadMarker: 90 };
    const writing = { ...done, status: "running", replyInProgress: true } as const;
    const seen = markSeen({}, writing);
    expect(isUnread(done, seen)).toBe(true);
    expect(isUnread(done, markSeen(seen, done))).toBe(false);
  });

  it("#6366: a local read of a repeated mark does not hide the next reply at that time", () => {
    const marked = { ...task(100), unreadMarker: 101 };
    const seen = markSeen({}, marked);
    expect(isUnread(marked, seen)).toBe(false);
    expect(markSeen(seen, marked)).toBe(seen);
    expect(isUnread(task(101), seen)).toBe(true);
  });

  it.each([
    {
      name: "another device marks it unread",
      opened: null,
      now: { unreadMarker: 120 },
      left: true,
    },
    { name: "it is marked again", opened: 90, now: { unreadMarker: 120 }, left: true },
    { name: "its mark stays", opened: 90, now: { unreadMarker: 90 }, left: false },
    { name: "a reply comes", opened: null, now: { updatedAt: 140 }, left: false },
    {
      name: "a reply comes under its mark",
      opened: 90,
      now: { updatedAt: 140, unreadMarker: 90 },
      left: false,
    },
  ])(
    "#6366: a read-only viewer leaves a chat after $name while open (unread: $left)",
    async ({ opened, now, left }) => {
      const key = "agent:otto:backup-check";
      const other = { ...task(50, false), key: "agent:otto:disk-space" };
      const visit = { current: { key, marker: opened } };
      let selection!: ReturnType<typeof useSelection>;
      function View({ row }: { row: Task }) {
        const state = {
          ...initialState,
          bots: [{ id: "otto", name: "Otto" } as Bot],
          tasksByBot: { otto: [row, other] },
        };
        selection = useSelection(state, false, visit);
        return null;
      }
      const row = { ...task(100), unreadMarker: opened };
      let tree!: ReturnType<typeof create>;
      await act(() => void (tree = create(createElement(View, { row }))));
      await act(() => selection.selectTask("otto", key));
      const changed = { ...row, ...now };
      await act(() => tree.update(createElement(View, { row: changed })));
      await act(() => selection.selectTask("otto", other.key));
      expect(selection.task?.key).toBe(other.key);
      expect(isUnread(changed, selection.unreadSeen)).toBe(left);
      // Opened again, it is read with the mark it has now.
      visit.current = { key, marker: changed.unreadMarker };
      await act(() => selection.selectTask("otto", key));
      await act(() => selection.selectTask("otto", other.key));
      expect(isUnread(changed, selection.unreadSeen)).toBe(false);
    },
  );

  it("never shows a dot the gateway does not report", () => {
    expect(isUnread(task(100, false), {})).toBe(false);
  });

  it("does not create a new map when nothing changed", () => {
    const seen = markSeen({}, task(100));
    expect(markSeen(seen, task(100))).toBe(seen);
  });
});

it("F-023: a waiting task counts once, even when also unread, unless it is on screen", () => {
  const waiting: Task = { ...task(100, false), status: "waiting", waitingFor: "approval" };
  const tasks = { otto: [waiting, { ...task(200), key: "agent:otto:disk-space" }] };
  expect(badgeCount(tasks, {}, null)).toBe(2);
  waiting.unread = true;
  expect(badgeCount(tasks, {}, null)).toBe(2);
  expect(badgeCount(tasks, {}, waiting.key)).toBe(1);
});

it("F-023: a followed task counts only new replies or a wait while hidden, and neither when shown", () => {
  const atHide = task(100, false);
  const reply = task(150, false);
  const waiting: Task = { ...atHide, status: "waiting", waitingFor: "question" };
  const hidden = (current: Task) => badgeCount({ otto: [current] }, {}, null, atHide);
  expect(hidden(atHide)).toBe(0);
  expect(hidden(reply)).toBe(1);
  expect(hidden(waiting)).toBe(1);
  expect(hidden({ ...waiting, updatedAt: 150, unread: true })).toBe(1);
  expect(badgeCount({ otto: [reply] }, {}, reply.key)).toBe(0);
  expect(badgeCount({ otto: [waiting] }, {}, waiting.key)).toBe(0);
});

it("#3535: a hidden call leaves replies off the badge, but failures, waits and other tasks still count", () => {
  const atHide = task(100, false);
  const reply = task(150, true);
  const other = { ...task(160), key: "agent:otto:disk-space" };
  const tasks = { otto: [reply, other] };
  expect(badgeCount(tasks, {}, null, atHide)).toBe(2);
  expect(badgeCount(tasks, {}, null, atHide, reply.key)).toBe(1);
  const failed: Task = { ...reply, status: "failed" };
  expect(badgeCount({ otto: [failed] }, {}, null, atHide, reply.key)).toBe(1);
  const waiting: Task = { ...reply, status: "waiting", waitingFor: "approval" };
  expect(badgeCount({ otto: [waiting] }, {}, null, atHide, reply.key)).toBe(1);
});

it("#5612: the badge counts a failed chat the same while its message waits for the reset and after", () => {
  const atHide = task(100, false);
  const failed: Task = { ...task(150), status: "failed" };
  const waits: Task = { ...failed, status: "idle", waitsForReset: true };
  for (const calling of [null, failed.key])
    for (const each of [failed, waits])
      expect(badgeCount({ otto: [each] }, {}, null, atHide, calling)).toBe(1);
});

it("#3535: my spoken message stays off the hidden badge while queued or running, but a failure of that same turn counts", () => {
  const hidden = task(100, false);
  for (const status of ["queued", "running"] as const) {
    const current = { ...task(150), status };
    const tasks = { otto: [current] };
    expect(badgeCount(tasks, {}, null, hidden, current.key)).toBe(0);
    expect(badgeCount(tasks, {}, null, hidden)).toBe(1);
    const heard = { ...current, onCall: true };
    expect(badgeCount(tasks, {}, null, heard)).toBe(0);
    const failure: Task = { ...current, status: "failed" };
    for (const calling of [current.key, null])
      expect(badgeCount({ otto: [failure] }, {}, null, heard, calling)).toBe(1);
  }
});

it("#3617: another person's chat has no place on the badge while it waits for someone else, and one's own keeps it", () => {
  const badge = (each: Task) => badgeCount({ otto: [each] }, {}, null);
  const own: Task = { ...task(100), status: "running", waitsForOthers: true };
  expect(own.unread).toBe(true);
  expect(badge(own)).toBe(1);
  expect(badge({ ...own, cantWrite: true })).toBe(0);
  const mine = { status: "waiting", waitingFor: "approval", cantWrite: true } as const;
  expect(badge({ ...task(100), ...mine })).toBe(1);
});
