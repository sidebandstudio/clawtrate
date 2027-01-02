// What `read_task` tells a bot of the files in its other chats.
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { readTask } from "../src/tools/read-task.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { testRecord } from "./helpers.ts";

const HASH = "a".repeat(64);

/** What `read_task` gives from one of the bot's tasks of another, where a file came with `words`. */
function read(words: string, from: "person" | "bot") {
  const record = testRecord(undefined, { newId: randomUUID });
  onTestFinished(() => record.close());
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: 1000 });
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const task = () => String(ok("task.create", { botId: "bot-1" }).events[0]!.taskId);
  const taskId = task();
  const put = ok("file.put", {
    ...{ taskId, name: "lease.pdf", type: "application/pdf", size: 3, hash: HASH },
  }).events[0]!.payload.file as { id: string };
  ok("message.send", {
    taskId,
    text: from === "person" ? words : "Make the report.",
    ...(from === "person" && { files: [put.id] }),
  });
  const turn = record.snapshot(taskId).turns[0]!;
  ok("turn.begin", { turnId: turn.id, subscriptionId: "codex" });
  ok("turn.hand", { turnId: turn.id });
  if (from === "bot")
    ok("file.send", {
      ...{ taskId, name: "report.pdf", type: "application/pdf", size: 3, hash: HASH },
      ...(words !== "" && { caption: words }),
    });
  ok("turn.end", { turnId: turn.id, status: "finished" });
  const context = { record, botId: "bot-1", taskId: task() } as unknown as ToolContext;
  const answer = readTask.run({ task_id: taskId }, context) as { text: string };
  // The task's own title can be made from the file's name.
  return JSON.stringify((JSON.parse(answer.text) as { messages: unknown }).messages);
}

it("#9420: the words that came with a file are read", () => {
  expect(read("My lease.", "person")).toContain("My lease.");
  expect(read("The report.", "bot")).toContain("The report.");
});

it("#9420: a bot that reads its other task is told of the file the person sent there without words", () => {
  expect(read("", "person")).toContain('"files":["lease.pdf"]');
});

it("#9420: a bot that reads a task it started is told of the file that task handed over", () => {
  expect(read("", "bot")).toContain('"files":["report.pdf"]');
});
