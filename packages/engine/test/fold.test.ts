// The one rule by which words are compared when somebody looks for something (#7326): what it takes
// off, what it leaves, and that a long search doesn't pay for it where no accent can be.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createBot, searchBotFolder } from "../src/bots/index.ts";
import { fold } from "../src/fold.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { testRecord } from "./helpers.ts";

const finds = (text: string, query: string) => fold(text).includes(fold(query));
/** The same word with each accent as a character of its own, as a Mac's file names can have it. */
const apart = (text: string) => text.normalize("NFD");

it("#7326: a word is found with and without its accents, however they are written", () => {
  for (const [text, query] of [
    ["Meet at the Café", "cafe"],
    ["Meet at the cafe", "café"],
    ["MÜNCHEN", "munchen"],
    [apart("Résumé.pdf"), "résumé"],
    ["Résumé.pdf", apart("résumé")],
    ["Ёлка", "елка"],
    ["Άνοιξη", "ανοιξη"],
    ["İstanbul", "istanbul"],
    [apart("が"), "が"],
    [apart("각"), "각"],
    ["Ada’s Café – plan", "ada's cafe - plan"],
  ] as const)
    expect(finds(text, query), `${text} by ${query}`).toBe(true);
});

it("#7326: a mark that makes another letter stays, and so does everything that is no accent", () => {
  for (const [text, query] of [
    ["が", "か"],
    ["각", "가"],
    ["कि", "का"],
    ["straße", "strase"],
    ["it’s", "its"],
  ] as const)
    expect(finds(text, query), `${text} by ${query}`).toBe(false);
  expect(fold("ΟΔΟΣ")).toBe("οδοσ");
});

/** A chat of these messages, and what a search of it finds. */
function chat(messages: string[]) {
  const record = testRecord();
  let at = 0;
  const commit = (kind: string, payload: object) =>
    record.commit({ id: `c${(at += 1)}`, kind, payload: payload as never, at });
  const taskId = String(commit("task.create", { botId: "bot-1" }).events[0]!.taskId);
  for (const text of messages) commit("message.send", { taskId, text });
  return (text: string) => {
    const answer = record.readers()["messages.search"]!({ text }) as {
      value: { hits: { excerpt: string }[] };
    };
    return answer.value.hits.map(({ excerpt }) => excerpt);
  };
}

it("#7326: Search finds a message by a word without its accent, and shows it as it was written", () => {
  const search = chat(["Meet at the **Café** Müller.", "No coffee today."]);
  for (const words of ["cafe", "CAFÉ", apart("café"), "cafe muller"])
    expect(search(words), words).toEqual(["Meet at the Café Müller."]);
  // An accent alone is looked for as it is typed: every message holds the nothing it folds to.
  expect(search("\u0301")).toEqual([]);
});

it("#7326: a page of messages with no accents in them is only made lower case", () => {
  const search = chat(
    Array.from({ length: 60 }, (_, n) => `Step ${n} — “done” 🎉 …and 完了, it’s ready.`),
  );
  const normalize = vi.spyOn(String.prototype, "normalize");
  onTestFinished(() => normalize.mockRestore());
  search("nowhere");
  const calls = normalize.mock.calls.length;
  expect(calls).toBe(0);
});

it("#7326: a file is found by its name without the accent, and by it when a Mac wrote the name", async () => {
  const root = tempDir("engine-fold-");
  const { id } = createBot(root, { name: "Moss", job: "", agent: "codex" });
  for (const name of [apart("Résumé.pdf"), "Übersicht.md"])
    writeFileSync(join(root, id, name), "x");
  const names = async (query: string) =>
    (await searchBotFolder(root, id, query, 10)).hits.map(({ name }) => name.normalize("NFC"));
  for (const query of ["resume", "résumé"])
    expect(await names(query), query).toEqual(["Résumé.pdf"]);
  expect(await names("ubersicht")).toEqual(["Übersicht.md"]);
});
