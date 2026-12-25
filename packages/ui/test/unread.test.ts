import type { Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { badgeCount, isUnread, markSeen } from "../src/unread.ts";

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
