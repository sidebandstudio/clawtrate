import { expect, it, vi } from "vitest";
import { chatMenuRows } from "../src/presentation/chat-menu.ts";

it("F-646 MENU: the chat menu has the same choices in order, with SF Symbols", () => {
  const redact = vi.fn((title: string) => title);
  const rows = chatMenuRows(2, true, redact);
  expect(rows).toEqual([
    { id: "tasks", title: "Tasks (2)", symbol: "list.bullet" },
    { id: "details", title: "Task details", symbol: "info.circle" },
  ]);
  expect(rows.filter((row) => row.destructive)).toEqual([]);
  expect(redact.mock.calls).toEqual([["Tasks (2)"], ["Task details"]]);
});

it("F-646 MENU: the chat menu only includes choices offered in that chat", () => {
  const redact = (title: string) => `[${title}]`;
  expect(chatMenuRows(null, true, redact).map((row) => row.title)).toEqual(["[Task details]"]);
  expect(chatMenuRows(0, false, redact).map((row) => row.title)).toEqual(["[Tasks (0)]"]);
  expect(chatMenuRows(null, false, redact)).toEqual([]);
});
