import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  createBot,
  diskNames,
  listBotFiles,
  readBotFile,
  writeBotFile,
} from "../../src/bots/index.ts";
import { addReferenceFile } from "../../src/bots/references.ts";

const onWindows = process.platform === "win32";

it("#6118: a disk is asked each thing about names by itself, and says what it does with real files", () => {
  const root = tempDir("disk-names-");
  const names = diskNames(root);
  expect(readdirSync(root)).toEqual([]);
  if (onWindows)
    expect(names).toEqual({
      ...{ takesNames: false, takesWindowsNames: true },
      ...{ tellsCaseApart: false, tellsAccentsApart: true },
    });
  expect(names.takesNames || names.takesWindowsNames).toBe(true);
  for (const [two, apart] of [
    [["Meeting notes.md", "meeting Notes.md"], names.tellsCaseApart],
    [["Caf\u00e9.md", "Cafe\u0301.md"], names.tellsAccentsApart],
  ] as const) {
    const folder = join(root, two[0]);
    mkdirSync(folder);
    for (const name of two) writeFileSync(join(folder, name), name);
    expect(readdirSync(folder)).toHaveLength(apart ? 2 : 1);
    expect(readFileSync(join(folder, two[0]), "utf8")).toBe(two[apart ? 0 : 1]);
  }
});

it("#6118: a bot's folder keeps spaces and accents in names as they are written, and is given no file whose name the disk would change", () => {
  const root = tempDir("disk-names-bot-");
  const { tellsAccentsApart } = diskNames(root);
  const { id } = createBot(root, { name: "Ada", job: "", agent: "claude" });
  const names = ["memory/Caf\u00e9.md", "memory/My trip/Meeting notes.md"];
  if (tellsAccentsApart) names.push("memory/Cafe\u0301.md");
  for (const name of names) writeBotFile(root, id, name, `This is ${name}.`, null);
  for (const name of names) expect(readBotFile(root, id, name).text).toBe(`This is ${name}.`);
  const listed = listBotFiles(root, id).map(({ name }) => name);
  expect(listed.filter((name) => name.startsWith("memory/")).toSorted()).toEqual(names.toSorted());

  const give = (name: string) => () => addReferenceFile(join(root, id), name, "Kept.", []);
  expect(give("plan.md")).not.toThrow();
  if (onWindows) expect(give("plan.")).toThrow();
  else expect(give("plan.")).not.toThrow();
});
