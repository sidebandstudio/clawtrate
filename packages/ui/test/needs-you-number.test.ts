// The number in the notification for several things that wait is the number of rows Needs you then
// shows (#5081): both are read from the same state, here side by side.

import { waitingNotices, type NoticeState, type Task } from "@clawtrate/core";
import { expect, it } from "vitest";
import { needsYouRows } from "../src/needs-you/fold.ts";

it("#5081: Needs you lists exactly the things the notification counts, in the same order", () => {
  const task = (key: string, more: object) =>
    ({ key, botId: key[0], sessionId: key, title: key, preview: null, ...more }) as unknown as Task;
  const asks = (key: string, kind: "question" | "approval", createdAt: number) =>
    task(key, { status: "waiting", waitingFor: kind, asking: { requestId: key, kind, createdAt } });
  const waits = (...stands: string[]) => ({
    serviceWaits: stands.map((each, seq) => ({
      seq,
      stands: each,
      service: "slack",
      at: 10 + seq,
    })),
  });
  const read = { gatewayId: "g", target: 1, connectedAt: 1 };
  const state = {
    connection: { status: "connected", ...read },
    discovery: { tasksRead: read, botsRead: read },
    bots: [
      { id: "a", name: "Fern" },
      { id: "b", name: "Pip" },
    ],
    tasksByBot: {
      a: [
        asks("a1", "question", 30),
        task("a2", { status: "running", ...waits("post", "posting", "start") }),
        task("a3", { status: "failed" }),
      ],
      b: [asks("b1", "approval", 5), task("b2", { status: "waiting" })],
      gone: [asks("c1", "approval", 1)],
    },
  } as unknown as NoticeState;
  const rows = needsYouRows(state.bots, state.tasksByBot).map(({ asking }) => asking.requestId);
  expect(rows).toEqual(["b1", "service-0", "service-2", "a1"]);
  expect(waitingNotices(state)!.map(({ notice }) => notice.requestId)).toEqual(rows);
});
