// The one rule by which words are compared when somebody looks for something (#7326): what it takes
// off, what it leaves, and that a long search doesn't pay for it where no accent can be.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createBot, searchBotFolder } from "../src/bots/index.ts";
import { fold, holdsWords, wordsIn } from "../src/fold.ts";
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
  return (text: string, words?: boolean) => {
    const answer = record.readers()["messages.search"]!({ text, words }) as {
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

it("#9332: the words of a query are looked for one by one, without the punctuation around them", () => {
  expect(wordsIn("Dentist,  (Friday)? dentist")).toEqual(["dentist", "friday"]);
  // One word has no other way to stand.
  for (const query of ["friday", "friday?", " ", "friday friday"])
    expect(wordsIn(query), query).toEqual([]);
  expect(holdsWords("On Friday: the Déntist", "dentist friday")).toBe(true);
  expect(holdsWords("The dentist called", "dentist friday")).toBe(false);
  expect(holdsWords("friday", "friday")).toBe(false);
});

it("#9332: a search for the words of a message finds them apart and in any order, and shows where they are", () => {
  const long = `The dentist called. ${"Nothing else to say today. ".repeat(12)}Your appointment is on Friday.`;
  const search = chat([
    "The dentist moved your appointment to Friday.",
    "The dentist called.",
    "| Item | Cost |\n| --- | --- |\n| Rent | 900 |",
    long,
  ]);
  expect(search("friday dentist")).toEqual([]);
  const [far, near, ...none] = search("friday dentist", true);
  expect(near).toBe("The dentist moved your appointment to Friday.");
  expect(far).toMatch(/^The dentist called\./);
  expect(none).toEqual([]);
  // The longest word tells the most of why it was found.
  expect(search("the appointment", true)[0]).toContain("Your appointment is on Friday.");
  expect(search("cost 900", true)).toHaveLength(1);
});

it("#9332: words that bold or italics split are found apart too", () => {
  const marked = "On Friday: the dent**ist** and R&amp;_D_.";
  const search = chat([marked, "Friday only."]);
  expect(search("dentist friday", true)).toEqual(["On Friday: the dentist and R&D."]);
  // Too long to be drawn for its excerpt, which is then cut from the plain words.
  const long = chat([`${marked} ${"Nothing else. ".repeat(3_000)}`]);
  expect(long("dentist friday", true)[0]).toContain("the dentist and");
});

it("#9332: a file is found by words that its name, or its path, holds apart", async () => {
  const root = tempDir("engine-fold-");
  const { id } = createBot(root, { name: "Moss", job: "", agent: "codex" });
  mkdirSync(join(root, id, "Lisbon"));
  for (const name of ["q3-budget-report.pdf", join("Lisbon", "Hotels.md")])
    writeFileSync(join(root, id, name), "x");
  const names = async (query: string) =>
    (await searchBotFolder(root, id, query, 10)).hits.map(({ name }) => name);
  expect(await names("report q3")).toEqual(["q3-budget-report.pdf"]);
  expect(await names("hotels lisbon")).toEqual(["Hotels.md"]);
  expect(await names("report lisbon")).toEqual([]);
});

it("#9332: files that only hold the words apart hide no file that has them as typed", async () => {
  const root = tempDir("engine-fold-");
  const { id } = createBot(root, { name: "Moss", job: "", agent: "codex" });
  mkdirSync(join(root, id, "z", "budget report"), { recursive: true });
  for (let n = 0; n < 4; n += 1) writeFileSync(join(root, id, `report-budget-${n}.md`), "x");
  writeFileSync(join(root, id, "z", "budget report", "notes.md"), "x");
  writeFileSync(join(root, id, "z", "My budget report.md"), "x");
  const { hits, complete } = await searchBotFolder(root, id, "budget report", 3);
  expect(hits.map(({ name }) => name)).toEqual([
    "My budget report.md",
    "notes.md",
    "report-budget-0.md",
  ]);
  expect(complete).toBe(false);
});

it("#9332: a settled chat named as typed comes before newer ones that hold the words apart", () => {
  const record = testRecord();
  const settle = (title: string, at: number) => {
    const made = record.commit({
      id: `make-${at}`,
      kind: "task.create",
      payload: { botId: "bot-1", title } as never,
      at,
    });
    const taskId = String(made.events[0]!.taskId);
    record.commit({
      id: `settle-${at}`,
      kind: "task.archive",
      payload: { taskId, archived: true } as never,
      at,
    });
  };
  settle("The dentist Friday", 1);
  for (let at = 2; at < 7; at += 1) settle(`Friday ${at}: dentist`, at);
  const page = (after?: object) =>
    (
      record.readers()["tasks.archived"]!({ text: "dentist friday", limit: 2, after }) as {
        value: { tasks: { title: string }[]; next: object | null };
      }
    ).value;
  const titles: string[] = [];
  let next: object | null | undefined;
  do {
    const read = page(next ?? undefined);
    titles.push(...read.tasks.map((task) => task.title));
    next = read.next;
  } while (next);
  expect(titles).toEqual([
    "The dentist Friday",
    ...[6, 5, 4, 3, 2].map((at) => `Friday ${at}: dentist`),
  ]);
});

it("#9332: a settled chat is found by words its name holds apart", () => {
  const record = testRecord();
  const commit = (id: string, kind: string, payload: object) =>
    record.commit({ id, kind, payload: payload as never, at: 1 });
  const title = "Friday with the dentist";
  const taskId = String(commit("c1", "task.create", { botId: "bot-1", title }).events[0]!.taskId);
  commit("c2", "task.archive", { taskId, archived: true });
  const named = (text: string) =>
    (
      record.readers()["tasks.archived"]!({ text }) as { value: { tasks: { title: string }[] } }
    ).value.tasks.map((task) => task.title);
  expect(named("dentist friday")).toEqual([title]);
  expect(named("dentist monday")).toEqual([]);
});
