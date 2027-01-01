// The rules of a chat read back past what it keeps: which page is next, and what the lines say.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { EarlierNotShown, wantsEarlier } from "../src/Conversation.tsx";
import { earlierReader, findHistory, searchWay } from "../src/find-history.ts";
import { GapContext, GapLine } from "../src/GapLine.tsx";
import { gapFrom, pageEdge } from "../src/read-back.ts";

const items = [10, 20, 30, 40].map((timestamp) => ({
  id: `note-${timestamp}`,
  role: "user" as const,
  timestamp,
}));
const full = { status: "ready", hasMore: true, earlierLimit: true } as const;
const readsOn = { ...full, readsBack: true } as const;
const gap = { ...full, gapBefore: "note-30" } as const;

it("#5979: a chat as long as it can be shown reads on where it can, and else says it ends", () => {
  expect(wantsEarlier(full, 0)).toBe(false);
  expect(wantsEarlier(readsOn, 0)).toBe(true);
  // Read back to its first message: nothing is above, whatever was let go below.
  expect(wantsEarlier(gap, 0)).toBe(false);
  type Shown = Parameters<typeof EarlierNotShown>[0];
  const line = (transcript: Shown["transcript"], more: Omit<Shown, "transcript"> = {}) =>
    renderToStaticMarkup(createElement(EarlierNotShown, { transcript, ...more }));
  expect(line(full)).toContain("Earlier messages aren&#x27;t shown here.");
  expect(line(readsOn)).toBe("");
  expect(line(gap)).toBe("");
  expect(line(readsOn, { loading: true })).toContain("Loading earlier messages…");
  expect(line(readsOn, { onLoad: () => {} })).toContain(">Load earlier messages</button>");
  expect(line(full, { onLoad: () => {} })).not.toContain("<button");
  const failed = line(readsOn, { onAgain: () => {} });
  expect(failed).toContain("Couldn&#x27;t load earlier messages.");
  expect(failed).toContain(">Try again</button>");
});

it("#5979: Find says that it looks only through what is shown of a longer chat", () => {
  const page = { sessionKey: "harbour", items };
  expect(findHistory("harbour", { ...page, ...readsOn }, true)).toBe("limited");
  expect(findHistory("harbour", { ...page, ...gap }, true)).toBe("limited");
});

it("#5979: the search for a message goes on above what is shown, or in the gap, until it is read", () => {
  expect(searchWay({ ...readsOn, items }, 5)).toBe("up");
  // Not older than all that is shown: it was let go.
  expect(searchWay({ ...readsOn, ...gap, items }, 25)).toBe("newest");
  expect(searchWay({ ...readsOn, ...gap, items }, 5)).toBe("up");
  expect(searchWay({ ...gap, items }, 5)).toBe("newest");
  expect(searchWay({ hasMore: true, items }, null)).toBe("up");
  expect(searchWay({ hasMore: false, items }, 5)).toBe(null);
  // An engine that can't read on: it ends there, as before.
  expect(searchWay({ ...full, items }, 5)).toBe(null);
  // Once begun it never turns back: going up makes a gap of its own, read on the way.
  expect(searchWay({ ...readsOn, ...gap, items }, 25, "newest")).toBe("newest");
  expect(searchWay({ ...readsOn, items }, 25, "newest")).toBe("up");
  expect(searchWay({ ...readsOn, ...gap, items }, 25, "up")).toBe("up");
  expect(searchWay({ ...gap, items }, 25, "up")).toBe(null);
});

it("#5979: each page changes where the next is asked from, on either side of the gap", () => {
  const edge = pageEdge(items, "note-30");
  expect(pageEdge(items.slice(1), "note-30")).not.toBe(edge);
  expect(pageEdge(items.toSpliced(2, 0, { ...items[0]!, id: "note-25" }), "note-30")).not.toBe(
    edge,
  );
  expect(pageEdge(items, "note-20")).not.toBe(edge);
  // A new message at the end asks for nothing.
  expect(pageEdge([...items, { ...items[0]!, id: "note-50" }], "note-30")).toBe(edge);
  expect(pageEdge(items, undefined)).toBe("note-10");
});

it("#5979: a read is shared by all that ask the same way, and says which way", async () => {
  const sent: unknown[] = [];
  const read = earlierReader("harbour", (command) => {
    sent.push(command);
    return Promise.resolve();
  });
  await Promise.all([read("up"), read("up"), read("down"), read()]);
  expect(sent).toEqual([
    { type: "loadEarlier", key: "harbour", way: "up" },
    { type: "loadEarlier", key: "harbour", way: "down" },
    { type: "loadEarlier", key: "harbour" },
  ]);
});

it("#5979: a reader above the gap goes on down, one below it up, and one at the end up", () => {
  const box = (top: number, bottom: number) => ({ getBoundingClientRect: () => ({ top, bottom }) });
  const scroller = (top: number) =>
    ({ ...box(0, 600), querySelector: () => box(top, top + 30) }) as unknown as HTMLElement;
  expect(gapFrom(scroller(900), false)).toEqual({ way: "down", near: true });
  expect(gapFrom(scroller(1100), false)).toEqual({ way: "down", near: false });
  expect(gapFrom(scroller(-300), false)).toEqual({ way: "newest", near: true });
  expect(gapFrom(scroller(-900), false)).toEqual({ way: "newest", near: false });
  // The newest part is short, and all in view with the gap above it.
  expect(gapFrom(scroller(400), true)).toEqual({ way: "newest", near: true });
  const none = { ...box(0, 600), querySelector: () => null } as unknown as HTMLElement;
  expect(gapFrom(none, false)).toBe(null);
});

it("#5979: the gap's line says it loads, or what to press", () => {
  const load = vi.fn();
  const line = (value: { loading: boolean; failed: boolean; load: (() => void) | null }) =>
    renderToStaticMarkup(createElement(GapContext.Provider, { value }, createElement(GapLine)));
  const loading = line({ loading: true, failed: false, load });
  expect(loading).toContain('role="status"');
  expect(loading).toContain("Loading messages…");
  expect(loading).not.toContain("<button");
  const failed = line({ loading: false, failed: true, load });
  expect(failed).toContain("Couldn&#x27;t load these messages.");
  expect(failed).toContain(">Try again</button>");
  expect(line({ loading: false, failed: false, load })).toContain(">Load messages</button>");
  expect(line({ loading: false, failed: false, load: null })).toContain("disabled");
});
