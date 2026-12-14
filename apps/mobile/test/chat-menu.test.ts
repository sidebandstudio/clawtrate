import { expect, it, vi } from "vitest";
import type { Task } from "@clawtrate/core";
import { chatMenuRows, otherTaskCount } from "../src/presentation/chat-menu.ts";

it("F-646 MENU: the chat menu has the same choices in order, with SF Symbols", () => {
  const redact = vi.fn((title: string) => title);
  const rows = chatMenuRows(2, true, redact);
  expect(rows).toEqual([
    { id: "tasks", title: "Other tasks (2)", symbol: "list.bullet" },
    { id: "details", title: "Task details", symbol: "info.circle" },
  ]);
  expect(rows.filter((row) => row.destructive)).toEqual([]);
  expect(redact.mock.calls).toEqual([["Other tasks (2)"], ["Task details"]]);
});

it("F-646 MENU: the chat menu only includes choices offered in that chat", () => {
  const redact = (title: string) => `[${title}]`;
  expect(chatMenuRows(null, true, redact).map((row) => row.title)).toEqual(["[Task details]"]);
  expect(chatMenuRows(0, false, redact).map((row) => row.title)).toEqual(["[Other tasks (0)]"]);
  expect(chatMenuRows(null, false, redact)).toEqual([]);
});

it("F-427 F-717: Other tasks counts every task of the bot but the open one, the main conversation among them", () => {
  const task = (key: string, isMain = false) => ({ key, botId: "otto", isMain }) as Task;
  const main = task("otto-main", true);
  const tasks = [main, task("disk"), task("trip")];
  expect(otherTaskCount("otto", tasks, "otto-main")).toBe(2);
  expect(otherTaskCount("otto", tasks, "disk")).toBe(2);
  expect(otherTaskCount("otto", [main], "otto-main")).toBe(0);
  // A main conversation not made yet still counts from another task's chat.
  expect(otherTaskCount("otto", [task("disk")], "disk")).toBe(1);
});
