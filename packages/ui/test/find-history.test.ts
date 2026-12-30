import { afterEach, expect, it, vi } from "vitest";
import {
  earlierReader,
  findHistory,
  foldedMatches,
  matchIndex,
  matchPlace,
  searchEarlier,
} from "../src/find-history.ts";

const page = { sessionKey: "harbour", status: "ready", hasMore: true, items: [] } as const;

it("#6505: Find searches above an omitted message and still reports the gap at the beginning", () => {
  const before = { role: "user", id: "note-10" } as const;
  const after = { role: "user", id: "note-11" } as const;
  const gap = { role: "system", id: "too-large-messages:answer-10" } as const;
  const done = { ...page, hasMore: false };
  expect(findHistory("harbour", { ...page, items: [gap, after] }, true)).toBe("searching");
  expect(findHistory("harbour", { ...done, items: [before, gap, after] }, true)).toBe("limited");
  expect(findHistory("harbour", { ...done, items: [before, after] }, true)).toBe("complete");
  expect(findHistory("harbour", { ...done, items: [{ ...gap, role: "assistant" }] }, true)).toBe(
    "complete",
  );
  expect(
    findHistory("harbour", { ...done, items: [{ ...gap, id: "too-large-steps:note-10" }] }, true),
  ).toBe("limited");
  expect(findHistory("harbour", { ...page, items: [gap], earlierLimit: true }, true)).toBe(
    "limited",
  );
});

afterEach(() => {
  vi.useRealTimers();
});

it("#6505: Find distinguishes a pending read, a full window and a real miss", () => {
  expect(findHistory("harbour", page, true)).toBe("searching");
  expect(findHistory("harbour", { ...page, hasMore: false }, true)).toBe("complete");
  expect(findHistory("harbour", { ...page, earlierLimit: true }, true)).toBe("limited");
  expect(findHistory("harbour", { ...page, startsInRun: true }, true)).toBe("limited");
  expect(findHistory("harbour", page, false)).toBe("unavailable");
  expect(findHistory("sibling", page, true)).toBe("unavailable");
  expect(findHistory("harbour", undefined, true)).toBe("unavailable");
  expect(findHistory("harbour", { ...page, status: "error" }, true)).toBe("unavailable");
});

it("#6505: Find and a scroll share one earlier read on the exact open task", async () => {
  vi.useFakeTimers();
  const commands: unknown[] = [];
  let finish!: () => void;
  const read = earlierReader("harbour", (command) => {
    commands.push(command);
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const failed = vi.fn();
  const cancel = searchEarlier(read, failed);
  await vi.advanceTimersByTimeAsync(200);
  const scroll = read();
  expect(commands).toEqual([{ type: "loadEarlier", key: "harbour" }]);
  finish();
  await scroll;
  // The state can arrive after the command answers.
  cancel();
  await vi.runAllTimersAsync();
  expect(failed).not.toHaveBeenCalled();
});

it("#6505: leaving a query cancels its read and ignores a late failure", async () => {
  vi.useFakeTimers();
  const failed = vi.fn();
  let reject!: () => void;
  const read = vi.fn(
    () =>
      new Promise<void>((_, refuse) => {
        reject = refuse;
      }),
  );
  searchEarlier(read, failed)();
  await vi.runAllTimersAsync();
  expect(read).not.toHaveBeenCalled();
  const cancel = searchEarlier(read, failed);
  await vi.advanceTimersByTimeAsync(200);
  cancel();
  reject();
  await vi.runAllTimersAsync();
  expect(failed).not.toHaveBeenCalled();
});

it("#6505: a refused or unchanged page stops until the reader retries", async () => {
  vi.useFakeTimers();
  const failed = vi.fn();
  const read = vi.fn(async () => {});
  read.mockRejectedValueOnce(new Error("Unavailable"));
  const cancel = searchEarlier(read, failed);
  await vi.runAllTimersAsync();
  expect(failed).toHaveBeenCalledTimes(1);
  cancel();
  const retry = searchEarlier(read, failed);
  await vi.runAllTimersAsync();
  expect(failed).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
  retry();
});

it("#6505: a prepended hit keeps the selected occurrence in its original message", () => {
  const hit = (message: string) =>
    ({
      startContainer: { parentElement: { closest: () => ({ dataset: { message } }) } },
    }) as unknown as Range;
  const place = matchPlace([hit("note:1"), hit("note:1")], 1);
  const next = [hit("note:0"), hit("note:1"), hit("note:1")];
  expect(matchIndex(next, place)).toBe(2);
  expect(matchIndex(next, null)).toBe(0);
  expect(matchIndex([hit("note:0")], place)).toBe(0);
});

it("#6601: Find counts what a block of code holds behind Show all, and never what it shows", () => {
  const lines = Array.from({ length: 20 }, (_, n) => `step ${n + 1}`);
  const block = (at: number, words: string) =>
    lines.map((line, n) => (n === at - 1 ? words : line)).join("\n") + "\n";
  expect(foldedMatches(block(16, "open the quarry gate"), "Quarry")).toBe(1);
  expect(foldedMatches(block(20, "quarry, then the QUARRY road"), "quarry")).toBe(2);
  // The last line shown is searched where it is drawn.
  expect(foldedMatches(block(15, "open the quarry gate"), "quarry")).toBe(0);
  expect(foldedMatches(lines.join("\n"), "step")).toBe(5);
  // Not folded, or nothing to look for.
  expect(foldedMatches("open the quarry gate\n", "quarry")).toBe(0);
  expect(foldedMatches(lines.join("\n"), "")).toBe(0);
});
