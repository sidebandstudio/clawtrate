import { expect, it } from "vitest";
import { workItem } from "../../src/codex/items.ts";
import type { ThreadItem } from "../../src/codex/protocol/v2/ThreadItem.ts";
import type { WebSearchAction } from "../../src/codex/protocol/v2/WebSearchAction.ts";

it("#8972: a page Codex opened or looked in is an opened page, never a search for its address", () => {
  const url = "https://example.com/tides";
  const search = (query: string, action: WebSearchAction | null) =>
    workItem({ type: "webSearch", id: "w1", query, action, results: null }, true);
  const page = { kind: "tool_call", status: "completed", title: "WebFetch", detail: url };
  expect(search(url, { type: "openPage", url })).toEqual(page);
  expect(search(`'high' in ${url}`, { type: "findInPage", url, pattern: "high" })).toEqual(page);
  const asked = { kind: "search", status: "completed", title: "tide tables" };
  expect(search("tide tables", { type: "search", query: "tide tables", queries: null })).toEqual(
    asked,
  );
  expect(search("tide tables", null)).toEqual(asked);
});

it("#8972: a picture Codex looked at is a read of that file", () => {
  const path = "/srv/ada/references/harbour.png";
  const item: ThreadItem = { type: "imageView", id: "i1", path };
  expect(workItem(item, true)).toEqual({
    kind: "tool_call",
    status: "completed",
    title: "Read",
    detail: path,
    reads: [path],
  });
});
