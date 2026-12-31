// Where each chat left in this window was being read (#6476): by engine and task, the latest left
// only, and with none of the words read. The line itself is measured in a browser, in
// visual/reading-kept.visual.spec.ts.
import { expect, it } from "vitest";
import {
  chatOn,
  forgetLastRead,
  keepLastRead,
  lastReadOf,
  MAX_LAST_READ,
  placeAmong,
  sawThen,
} from "../src/return-place.ts";

const place = (item: string) => ({ item, offset: -12 });

it("#6476: a task of the same key on another engine has a place of its own", () => {
  keepLastRead(chatOn("engine:a", "main"), place("one"), "");
  expect(lastReadOf(chatOn("engine:b", "main"))).toBeUndefined();
  keepLastRead(chatOn("engine:b", "main"), null, "");
  expect(lastReadOf(chatOn("engine:a", "main"))?.place).toEqual(place("one"));
  expect(lastReadOf(chatOn("engine:b", "main"))?.place).toBeNull();
  forgetLastRead(chatOn("engine:a", "main"));
  expect(lastReadOf(chatOn("engine:a", "main"))).toBeUndefined();
});

it("#6476: only the chats left last are kept, one left again counting anew", () => {
  const chat = (n: number) => chatOn("engine:many", `task-${n}`);
  for (let n = 0; n < MAX_LAST_READ; n++) keepLastRead(chat(n), place(`m-${n}`), "");
  keepLastRead(chat(0), place("again"), "");
  keepLastRead(chat(MAX_LAST_READ), place("newest"), "");
  expect(lastReadOf(chat(0))?.place).toEqual(place("again"));
  expect(lastReadOf(chat(1))).toBeUndefined();
  expect(lastReadOf(chat(2))?.place).toEqual(place("m-2"));
});

it("#6476: what the reader had seen is told from what came since, and its words aren't kept", () => {
  const chat = chatOn("engine:seen", "main");
  keepLastRead(chat, place("one"), "The bins go out on Tuesday.");
  const last = lastReadOf(chat)!;
  expect(sawThen(last, "The bins go out on Tuesday.")).toBe(true);
  expect(sawThen(last, "The bins go out on Friday.")).toBe(false);
  expect(JSON.stringify(last)).not.toContain("bins");
});

it("#6476: a message read again is found by its new place on the page, and one that is gone isn't", () => {
  const items = [{ id: "row-a:0" }, { id: "row-b:4" }];
  expect(placeAmong(items, place("row-b:1"))).toEqual(place("row-b:4"));
  expect(placeAmong(items, place("row-a:0"))).toEqual(place("row-a:0"));
  expect(placeAmong(items, place("row-c:0"))).toBeNull();
});
