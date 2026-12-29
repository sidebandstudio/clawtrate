// The files a routine's editor would save (#6571): what the instruction names in the chat, what the
// person took out, chose or added, and what stops a save.
import {
  changedFields,
  sameRoutineFiles,
  type RoutineChatFile,
  type RoutineFile,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { draftFiles, fileChoices, filesProblem } from "../src/routines/Files.tsx";
import { fieldsOfDraft, forBot, mineOver, newDraft, type Draft } from "../src/routines/draft.ts";
import { fileLabel, ROUTINE_FILES } from "../src/routines/words.ts";

const chatFile = (id: string, name: string): RoutineChatFile => ({
  ...{ id, name, type: "", size: 5, at: 1, by: "person" },
});
const file = (id: string, name: string, more: Partial<RoutineFile> = {}): RoutineFile => ({
  ...{ id, name, type: "", size: 5, ...more },
});
const draft = (more: Partial<Draft> = {}): Draft => ({ ...newDraft("nova", [], 0), ...more });
const NONE = { uses: [], choose: [] };
const ids = (files: RoutineFile[]) => files.map(({ id }) => id);

it("#7408: files that read alike show their place in the chat, newest first", () => {
  const first = { ...chatFile("b", "Plan.csv"), at: 30000, size: 1210 };
  const second = { ...chatFile("a", "Plan.csv"), at: 10000, size: 1200 };
  const bot = { ...second, id: "c", by: "bot" } as const;
  const choices = fileChoices([first, second, bot], 60000, 2);
  expect(choices.map(({ file }) => file.id)).toEqual(["b", "a", "c"]);
  expect(choices.map(({ label }) => label)).toEqual([
    expect.stringMatching(/From you, .*1 KB · 1 of 5, newest first$/),
    expect.stringMatching(/From you, .*1 KB · 2 of 5, newest first$/),
    expect.stringMatching(/From the bot, .*1 KB$/),
  ]);
});

it("#6571: a file the words name is used until it is taken out, and never a second of its name", () => {
  const found = { uses: [chatFile("a", "Delivery.xlsx")], choose: [] };
  expect(draftFiles(draft(), found).files).toEqual([file("a", "Delivery.xlsx")]);
  expect(draftFiles(draft({ without: ["delivery.xlsx"] }), found).files).toEqual([]);
  // One added from the computer, or kept already, settles the name.
  const own = [file("b", "delivery.XLSX")];
  expect(ids(draftFiles(draft({ files: own }), found).files)).toEqual(["b"]);
});

it("#6571: two files of one name stop a save until the person chooses one or none", () => {
  const same = [chatFile("a", "Plan.pdf"), chatFile("b", "Plan.pdf")];
  const found = { uses: [], choose: [{ name: "Plan.pdf", files: same }] };
  const open = draftFiles(draft(), found);
  expect(open.files).toEqual([]);
  expect(filesProblem(open, true)).toBe("Choose which Plan.pdf to use.");
  const chosen = draftFiles(draft({ files: [file("b", "Plan.pdf")] }), found);
  expect([ids(chosen.files), filesProblem(chosen, true)]).toEqual([["b"], undefined]);
  expect(filesProblem(draftFiles(draft({ without: ["plan.pdf"] }), found), true)).toBeUndefined();
});

it("#6571: a lost file stops a new routine, not another change to the one that lost it", () => {
  const lost = draftFiles(draft({ files: [file("a", "Delivery.xlsx", { lost: true })] }), NONE);
  expect(filesProblem(lost, true)).toBe("Choose Delivery.xlsx again, or remove it.");
  expect(filesProblem(lost, false)).toBeUndefined();
  expect(ROUTINE_FILES.lost(lost.files)).toBe(
    "Delivery.xlsx is missing. This routine won't run until you choose it again.",
  );
});

it("#6698: files of one name are told apart by size, then by place", () => {
  const same = [
    ...[
      file("a", "Plan.pdf", { size: 82_000 }),
      file("b", "plan.pdf", { size: 82_100, lost: true }),
    ],
    ...[file("c", "Plan.pdf", { size: 91_000 }), file("d", "Other.csv")],
  ];
  expect(same.map((each) => fileLabel(each, same))).toEqual([
    ...["Plan.pdf (82 KB, 1 of 2)", "plan.pdf (82 KB, 2 of 2)", "Plan.pdf (91 KB)", "Other.csv"],
  ]);
  expect(ROUTINE_FILES.lost(same)).toContain("plan.pdf (82 KB, 2 of 2) is missing.");
});

it("#6698: before their names are read, files are compared by id: as many others are a change", () => {
  const files = [file("a", "Delivery.xlsx"), file("b", "Shelves.csv")];
  const { files: _, ...bare } = fieldsOfDraft(draft({ files }));
  const unread = { ...bare, fileIds: ["a", "b"] };
  expect(changedFields(unread, { ...bare, files })).toEqual([]);
  expect(changedFields(unread, { ...bare, fileIds: ["a", "b"] })).toEqual([]);
  expect(changedFields(unread, { ...bare, fileIds: ["a", "c"] })).toEqual(["files"]);
  expect(changedFields(unread, bare)).toEqual(["files"]);
});

it("#6571: files stay with their bot, and a change of them is the person's own beside another's", () => {
  const files = [file("a", "Delivery.xlsx")];
  const mine = draft({ files, without: ["plan.pdf"] });
  expect(forBot(mine, "fern", [])).not.toHaveProperty("files");
  expect(forBot(mine, "nova", []).files).toBe(files);
  expect(fieldsOfDraft(draft())).not.toHaveProperty("files");
  const base = fieldsOfDraft(mine);
  const theirs = draft({ name: "Theirs", files: [file("c", "New.csv")] });
  expect(mineOver(theirs, { draft: { ...mine, files: [] }, base }).files).toEqual([]);
  expect(mineOver(theirs, { draft: mine, base }).files).toBe(theirs.files);
});

it("#6571: a saved copy is the file it was made from, never one that only shares its name and size", () => {
  const chosen = file("a", "Delivery.xlsx");
  expect(sameRoutineFiles([file("kept", "Delivery.xlsx", { from: "a" })], [chosen])).toBe(true);
  expect(sameRoutineFiles([file("kept", "Delivery.xlsx", { from: "b" })], [chosen])).toBe(false);
  expect(sameRoutineFiles([chosen], undefined)).toBe(false);
});

it("#6571: a name or a file past what the engine lists is said, and a save waits for fewer names", () => {
  const uses = Array.from({ length: 11 }, (_, n) => chatFile(`f${n}`, `f${n}.csv`));
  const over = draftFiles(draft(), { uses, choose: [] });
  expect(over.files).toHaveLength(11);
  expect(filesProblem(over, true)).toBe("A routine keeps at most 10 files. Remove 1.");
  // Several names to choose among count once each is chosen.
  const names = Array.from({ length: 11 }, (_, n) => `p${n}.pdf`);
  const choose = names.map((name) => ({ name, files: [chatFile(`${name}1`, name)] }));
  const chosen = draft({ files: names.map((name) => file(`${name}1`, name)) });
  expect(filesProblem(draftFiles(chosen, { uses: [], choose }), true)).toContain("at most 10");
  const cut = draftFiles(draft(), { uses: [], choose: [], more: 3 });
  expect(filesProblem(cut, true)).toBe(
    "The instructions name 3 more files than can be shown. Name fewer.",
  );
  expect(ROUTINE_FILES.older(5)).toBe("5 older files with this name aren't shown.");
});
