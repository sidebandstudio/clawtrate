import { afterEach, expect, it } from "vitest";
import { dropDrafts, readDraft, writeDraft } from "../src/kept-drafts.ts";
import { addLinkWords, takeLinkWords } from "../src/link-words.ts";

const here = { gatewayId: "one", taskKey: "main", team: true } as const;
const key = "engine:one|main";
const stock = { ...here, text: "Set up a bot team to ", onlyEmpty: true } as const;
const goal = { ...here, text: "Set up a bot team: Plan a trip" };
const take = () => takeLinkWords(here.gatewayId, here.taskKey)!;

afterEach(() => dropDrafts(() => true));

it("#5912: only the team's original suggestion can give way to a description", () => {
  addLinkWords(stock);
  writeDraft(key, take().text);
  addLinkWords(goal);
  expect(take().over).toEqual([stock.text]);
  writeDraft(key, "My own words");
  writeDraft(key, stock.text);
  addLinkWords(goal);
  expect(take().over).toBeUndefined();
  expect(readDraft(key)).toBe(stock.text);
});

it("#5912: a suggestion that never reached the box cannot claim words typed later", async () => {
  addLinkWords(stock);
  take(); // The box held a file.
  await Promise.resolve();
  writeDraft(key, stock.text);
  addLinkWords(goal);
  expect(take().over).toBeUndefined();
  writeDraft(key, "");
  addLinkWords(stock);
  writeDraft(key, take().text);
  addLinkWords(goal);
  expect(take().over).toEqual([stock.text]);
});

it("#5912: personal team descriptions wait together for their own chat", () => {
  addLinkWords(goal);
  addLinkWords({ ...goal, gatewayId: "two" });
  addLinkWords({ ...goal, text: "Find a hotel" });
  addLinkWords(stock);
  expect(take().text).toBe(`${goal.text}\n\nFind a hotel`);
  expect(take()).toBeNull();
  expect(takeLinkWords("two", "main")?.text).toBe(goal.text);
});
