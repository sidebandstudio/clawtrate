// Settling the chats a routine's old runs left, many at once, with one Undo (#5365). Each change is
// committed as the person or the runner commits it, against the engine's record alone.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Payload } from "../src/types.ts";
import { MAX_TASKS_AT_ONCE } from "../src/tasks/at-rest.ts";
import { testRecord } from "./helpers.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 9);

function engine() {
  const record = testRecord(undefined, { newId: randomUUID });
  const commit = (kind: string, payload: Payload, at: number, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at });
  const done = (kind: string, payload: Payload, at: number) => {
    const result = commit(kind, payload, at);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const routine = (target = "new-task") =>
    done(
      "checkin.create",
      {
        ...{ botId: "bot-1", name: "Morning", text: "Plan the day.", target },
        schedule: { kind: "every", ms: DAY, anchor: T0 },
      },
      T0,
    ).receipt.made[0]!;
  const send = (taskId: string, at: number) =>
    done("message.send", { taskId, text: "And then?" }, at).receipt.made[0]!;
  const begin = (messageId: string, at: number) => {
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false }, at);
    return turnId;
  };
  /** The chat of a run on `day`, answered and read. */
  const ran = (checkInId: string, day: number) => {
    const at = T0 + day * DAY;
    const { events } = done("checkin.run", { checkInId }, at);
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const turnId = begin(String(sent.payload.messageId), at + 1);
    done("turn.message", { turnId, messageId: randomUUID(), text: "Done.", whole: true }, at + 2);
    done("turn.end", { turnId, status: "finished" }, at + 3);
    done("task.mark", { taskId: sent.taskId!, unread: false }, at + 4);
    return sent.taskId!;
  };
  /** What the routine's page counts 30 days after `day`: the chats of its runs before it. */
  const old = (checkInId: string, day: number) => {
    const read = record.readers()["checkin.runs.old"]!;
    const answer = read({ checkInId, now: T0 + (day + 30) * DAY });
    return "value" in answer ? (answer.value as { taskIds: string[] }).taskIds : answer.refused;
  };
  /** The chats of the list, those settled left out. */
  const open = () => record.shell().tasks.flatMap(({ id, archivedAt }) => (archivedAt ? [] : [id]));
  return { record, commit, done, routine, send, begin, ran, old, open };
}

describe("a routine's old runs", () => {
  it("#5365: settles exactly the chats it counted, and Undo brings back exactly those", () => {
    const e = engine();
    const id = e.routine();
    const other = e.ran(e.routine(), 0);
    const chats = Array.from({ length: 6 }, (_, day) => e.ran(id, day));
    // One the person settled before: neither counted nor brought back.
    e.done("task.archive", { taskId: chats[1]! }, T0 + 6 * DAY);
    const counted = [chats[0]!, chats[2]!, chats[3]!];
    expect(e.old(id, 4)).toEqual(counted);

    const now = T0 + 34 * DAY;
    const settled = e.commit("tasks.archive", { taskIds: counted }, now, "press");
    expect(settled.receipt).toMatchObject({ status: "accepted", made: counted });
    expect(e.open().sort()).toEqual([other, chats[4]!, chats[5]!].sort());
    expect(e.old(id, 4)).toEqual([]);
    // Sent again after its answer was lost, it says the same and changes nothing.
    const again = e.commit("tasks.archive", { taskIds: counted }, now + 1, "press");
    expect(again.receipt).toEqual(settled.receipt);

    const undo = { taskIds: counted, archivedAt: settled.receipt.acceptedAt };
    expect(e.done("tasks.restore", undo, now + 2).receipt.made).toEqual(counted);
    expect(e.open().sort()).toEqual([other, chats[0]!, ...chats.slice(2)].sort());
    expect(e.old(id, 4)).toEqual(counted);
    expect(e.done("tasks.restore", undo, now + 3).receipt.made).toEqual([]);
  });

  it("#5365: Undo leaves out a run someone reopened since, and one they settled again themselves", () => {
    const e = engine();
    const id = e.routine();
    const [reopened, again, rest] = [e.ran(id, 0), e.ran(id, 1), e.ran(id, 2)];
    const now = T0 + 40 * DAY;
    const taskIds = [reopened, again, rest];
    e.done("tasks.archive", { taskIds }, now);
    for (const taskId of [reopened, again]) e.done("task.restore", { taskId }, now + 1);
    e.done("task.archive", { taskId: again }, now + 2);
    const undone = e.done("tasks.restore", { taskIds, archivedAt: now }, now + 3);
    expect(undone.receipt.made).toEqual([rest]);
    expect(e.open().sort()).toEqual([reopened, rest].sort());
  });

  it("#5365: a chat that is unread, has an open question or approval, a waiting message or a run under way, or is pinned, stays", () => {
    const e = engine();
    const id = e.routine();
    const [unread, question, approval, waiting, running, pinned, plain] = Array.from(
      { length: 7 },
      (_, day) => e.ran(id, day),
    ) as [string, string, string, string, string, string, string];
    const counted = [unread, question, approval, waiting, running, pinned, plain];
    const at = T0 + 7 * DAY;
    // Long after all of it, so that no chat stays because of when something was said there.
    expect(e.old(id, 400)).toEqual(counted);
    e.done("task.mark", { taskId: unread, unread: true }, at);
    for (const [taskId, kind] of [
      [question, "question"],
      [approval, "approval"],
    ] as const) {
      const options = ["allow_once", "decline"].map((each) => ({ id: each, label: each }));
      const asked = { requestId: randomUUID(), kind, prompt: "Which?", options, status: "open" };
      const turnId = e.begin(e.send(taskId, at), at);
      e.done("turn.request", { turnId, ...asked }, at);
      // A question stays open after its run.
      if (kind === "question") e.done("turn.end", { turnId, status: "finished" }, at);
      e.done("task.mark", { taskId, unread: false }, at);
    }
    e.send(waiting, at);
    e.begin(e.send(running, at), at);
    e.done("task.pin", { taskId: pinned, pinned: true }, at);
    expect(e.old(id, 400)).toEqual([plain]);
    // The same for a press that still names them, counted before all this: it stops nothing.
    const { receipt } = e.done("tasks.archive", { taskIds: counted }, T0 + 430 * DAY);
    expect(receipt.made).toEqual([plain]);
    expect(e.record.snapshot(running).turns.at(-1)).toMatchObject({ status: "running" });
    expect(e.open().sort()).toEqual(counted.slice(0, -1).sort());
  });

  it("#5365: a chat used after it was counted stays, by the engine's clock at the press", () => {
    const e = engine();
    const id = e.routine();
    const [used, plain] = [e.ran(id, 0), e.ran(id, 1)];
    expect(e.old(id, 10)).toEqual([used, plain]);
    // Answered and read, so that nothing but the time keeps it.
    const at = T0 + 40 * DAY;
    e.done("turn.end", { turnId: e.begin(e.send(used, at), at), status: "finished" }, at);
    e.done("task.mark", { taskId: used, unread: false }, at);
    const press = (time: number) =>
      e.done("tasks.archive", { taskIds: [used, plain] }, time).receipt.made;
    expect(press(at + 1)).toEqual([plain]);
    expect(press(at + 30 * DAY)).toEqual([]);
    expect(press(at + 30 * DAY + 1)).toEqual([used]);
  });

  it("#5365: a chat another routine still keeps its runs in stays, also while that one is paused", () => {
    const e = engine();
    const id = e.routine();
    const [chat, plain] = [e.ran(id, 0), e.ran(id, 1)];
    const brief = e.done(
      "checkin.create",
      {
        ...{ botId: "bot-1", name: "Brief", text: "Sum up.", purpose: "brief", target: "one-task" },
        ...{ reads: [{ kind: "overnight" }], deliver: { chat: true, phone: false } },
        ...{ taskId: chat, schedule: { kind: "every", ms: DAY, anchor: T0 } },
      },
      T0 + 2 * DAY,
    ).receipt.made[0]!;
    e.done("checkin.disable", { checkInId: brief }, T0 + 2 * DAY);
    expect(e.old(id, 10)).toEqual([plain]);
    const press = () => e.done("tasks.archive", { taskIds: [chat, plain] }, T0 + 40 * DAY);
    expect(press().receipt.made).toEqual([plain]);
    e.done("checkin.remove", { checkInId: brief }, T0 + 40 * DAY);
    expect(press().receipt.made).toEqual([chat]);
  });

  it("#5365: a chat in which something was said since stays, and so does the one a routine keeps its runs in", () => {
    const e = engine();
    const id = e.routine();
    const chat = e.ran(id, 0);
    expect(e.old(id, 30)).toEqual([chat]);
    const turnId = e.begin(e.send(chat, T0 + 30 * DAY), T0 + 30 * DAY);
    e.done("turn.end", { turnId, status: "finished" }, T0 + 30 * DAY);
    e.done("task.mark", { taskId: chat, unread: false }, T0 + 30 * DAY);
    expect(e.old(id, 30)).toEqual([]);
    expect(e.old(id, 31)).toEqual([chat]);
    const one = e.routine("one-task");
    e.ran(one, 0);
    expect(e.old(one, 30)).toEqual([]);
    e.done("checkin.remove", { checkInId: id }, T0 + 32 * DAY);
    expect(e.old(id, 400)).toEqual([]);
  });

  it("#5365: a list that isn't one, or is too long, is refused, and a chat that is gone is left out", () => {
    const e = engine();
    const chat = e.ran(e.routine(), 0);
    const many = Array.from({ length: MAX_TASKS_AT_ONCE + 1 }, (_, n) => `chat-${n}`);
    const archivedAt = T0 + 40 * DAY;
    expect(e.commit("tasks.restore", { taskIds: [chat] }, archivedAt).receipt.status).toBe(
      "refused",
    );
    for (const kind of ["tasks.archive", "tasks.restore"]) {
      for (const taskIds of [undefined, "chat", [chat, 7], many])
        expect(e.commit(kind, { taskIds, archivedAt }, archivedAt).receipt.status, kind).toBe(
          "refused",
        );
      const taskIds = ["gone", chat, chat];
      const { made } = e.done(kind, { taskIds, archivedAt }, archivedAt).receipt;
      expect(made, kind).toEqual([chat]);
    }
    expect(e.old("gone", 400)).toEqual([]);
    expect(e.old(undefined as never, 400)).toBe("Bad read.");
    expect(e.old("gone", NaN)).toBe("Bad read.");
  });
});
