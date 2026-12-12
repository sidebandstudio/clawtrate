// The iPhone chat while a run is live and a gateway's history read brings in its reply's row
// (#952), through core's gateway client, as the chat reads it: the reply is drawn once, as the live
// row. The rows alone are in live-reply.test.ts; on the engine the reply's message comes with the
// end of its live text (engine-reply-stays.test.ts). Every name and text is invented.

import type { Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import { until } from "../../../packages/core/test/fake-gateway.ts";
import { chatRows, type ChatRow } from "../src/transcript.ts";

const LINK = { connected: true, closed: false };
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Old notes",
  preview: null,
  updatedAt: null,
  status: "running",
  unread: false,
};
const ANSWER = "That file does not exist, so the step failed. I will carry on without it.";

const rowsOf = (transcript: Parameters<typeof chatRows>[1]): ChatRow[] =>
  chatRows(TASK, transcript, "Otto", 0, LINK);
/** How many bubbles say this. */
const said = (rows: ChatRow[], text: string) =>
  rows.filter((row) => row.kind === "bot" && row.text === text).length;
const bubbles = (rows: ChatRow[]) => rows.filter((row) => row.kind === "bot").map((row) => row.id);
const words = (value: string) => ({ type: "text", text: value });

describe("#952: through the client, as the chat reads it", () => {
  const userRow = (key: string) => ({
    role: "user",
    content: "Look for my old notes.",
    idempotencyKey: key,
    __openclaw: { id: "u-1", seq: 1, idempotencyKey: key },
  });
  const answerRow = (runId: string) => ({
    role: "assistant",
    content: [words(ANSWER)],
    __openclaw: { id: "a-2", seq: 2, runId },
  });
  const frames = (runId: string) => [
    agentEvent(runId, 1, "lifecycle", { phase: "start", startedAt: 1_001 }),
    agentEvent(runId, 2, "assistant", { text: ANSWER, delta: ANSWER, itemId: "s:0" }),
  ];

  it("a run of this client's own message: once, before and after a read that holds its row", async () => {
    const gateway = grantingGateway();
    // The gateway's run of a message is named by the message's key.
    gateway.handlers["chat.send"] = (params) => ({
      runId: (params as { idempotencyKey: string }).idempotencyKey,
      status: "started",
    });
    const { client, transcript } = await openTask({ gateway });
    try {
      const id = client.sendMessage(KEY, "Look for my old notes.");
      await until(() => transcript().outbox[0]?.status === "sent");
      for (const payload of frames(id)) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      expect(bubbles(rowsOf(transcript()))).toEqual([`live:${id}`]);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow(`${id}:user`), answerRow(id)],
        inFlightRun: { runId: id },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2);
      const rows = rowsOf(transcript());
      expect(said(rows, ANSWER)).toBe(1);
      expect(bubbles(rows)).toEqual([`live:${id}`]);
    } finally {
      client.stop();
    }
  });

  it("a run another device started: once, keyed by the row the gateway keyed to it", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      for (const payload of frames("run-7")) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow("run-7:user"), answerRow("run-7")],
        inFlightRun: { runId: "run-7" },
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2);
      const rows = rowsOf(transcript());
      expect(said(rows, ANSWER)).toBe(1);
      expect(bubbles(rows)).toEqual(["live:run-7"]);
    } finally {
      client.stop();
    }
  });

  it("a reload in the middle: the run isn't followed whole any more, so its reply is drawn twice until it ends", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      for (const payload of frames("run-7")) gateway.emit("agent", payload);
      await until(() => transcript().runs[0]?.text === ANSWER);
      gateway.handlers["chat.history"] = () => ({
        messages: [userRow("run-7:user"), answerRow("run-7")],
        inFlightRun: { runId: "run-7" },
      });
      // What the chat's Try again does.
      client.closeSession(KEY);
      client.openSession(KEY);
      await until(() => transcript()?.status === "ready" && transcript().items.length === 2);
      // The run read back from history has no text yet: its reply is history's alone.
      expect(bubbles(rowsOf(transcript()))).toEqual(["a-2:1:t0"]);
      gateway.emit(
        "agent",
        agentEvent("run-7", 3, "assistant", { text: ANSWER, delta: "", itemId: "s:0" }),
      );
      await until(() => transcript().runs.some((run) => run.text === ANSWER));
      const rows = rowsOf(transcript());
      expect(transcript().runs[0]!.textAfter).toBeUndefined();
      expect(bubbles(rows)).toEqual(["a-2:1:t0", "live:run-7"]);
    } finally {
      client.stop();
    }
  });
});
